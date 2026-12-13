'use strict';

const { ServiceError, ToolInputError } = require('../errors');
const { localIso, parseDateInput } = require('../time');
const { resolveTargets } = require('./matching');
const { TuyaAdapter } = require('./tuya');
const { HomeAssistantAdapter } = require('./homeassistant');
const { clamp } = require('./util');

// Einheitliche Sicht auf alle Smart-Home-Anbindungen. Die Werkzeuge reden nur hiermit; welche
// Anbindung ein Gerät steuert, steht in device.adapter ("tuya" oder "ha").

const NOT_CONFIGURED =
  'Smart Home ist noch nicht eingerichtet. Dafür kommen die Tuya-Zugangsdaten (TUYA_ACCESS_ID, TUYA_ACCESS_SECRET) ' +
  'oder Home Assistant (HOME_ASSISTANT_URL, HOME_ASSISTANT_TOKEN) als Umgebungsvariablen in die Lambda-Funktion; die README erklärt es.';

const WEEK = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const DAY_INPUT = { MO: 'mo', DI: 'di', MI: 'mi', DO: 'do', FR: 'fr', SA: 'sa', SO: 'so' };
const DAY_WORDS = { mo: 'Mo', di: 'Di', mi: 'Mi', do: 'Do', fr: 'Fr', sa: 'Sa', so: 'So' };

function smartHomeConfigured(config) {
  return Boolean((config.tuyaAccessId && config.tuyaAccessSecret) || (config.homeAssistantUrl && config.homeAssistantToken));
}

function parseClock(value) {
  const match = /^(\d{1,2})[:.](\d{2})$/.exec(String(value || '').trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function minutesOf(clock) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

function clockOf(minutes) {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function describeDays(days) {
  if (!days || days.length === 7) return 'täglich';
  const key = WEEK.filter((d) => days.includes(d)).join(',');
  if (key === 'mo,di,mi,do,fr') return 'werktags';
  if (key === 'sa,so') return 'am Wochenende';
  return WEEK.filter((d) => days.includes(d)).map((d) => DAY_WORDS[d]).join(', ');
}

/** Liest wiederholung, zeitpunkt oder in_minuten wie bei den Erinnerungen. */
function planTiming(input, { now, timeZone }) {
  if (input.in_minuten !== undefined) {
    const minutes = Number(input.in_minuten);
    if (!(minutes >= 1)) throw new ToolInputError('in_minuten muss mindestens 1 sein');
    const at = new Date(Math.ceil((now.getTime() + minutes * 60000) / 60000) * 60000);
    const local = localIso(at, timeZone);
    return { time: local.slice(11, 16), date: local.slice(0, 10), days: null, relativeSec: minutes * 60, label: `in ${Math.round(minutes)} Minuten, um ${local.slice(11, 16)} Uhr` };
  }
  if (input.zeitpunkt) {
    const parsed = parseDateInput(input.zeitpunkt, timeZone);
    if (!parsed || !parsed.hasTime) throw new ToolInputError('zeitpunkt bitte als YYYY-MM-DDTHH:MM (Ortszeit)');
    if (parsed.date.getTime() <= now.getTime()) throw new ToolInputError('Der Zeitpunkt liegt in der Vergangenheit');
    const local = localIso(parsed.date, timeZone);
    return { time: local.slice(11, 16), date: local.slice(0, 10), days: null, label: `einmalig am ${Number(local.slice(8, 10))}.${Number(local.slice(5, 7))}. um ${local.slice(11, 16)} Uhr` };
  }
  if (input.wiederholung) {
    const { rhythmus, tage, uhrzeit } = input.wiederholung;
    const time = parseClock(uhrzeit);
    if (!time) throw new ToolInputError('wiederholung.uhrzeit bitte als HH:MM');
    let days = null;
    if (rhythmus === 'werktags') days = ['mo', 'di', 'mi', 'do', 'fr'];
    else if (rhythmus === 'wochenende') days = ['sa', 'so'];
    else if (rhythmus === 'woechentlich') {
      days = (tage || []).map((d) => DAY_INPUT[String(d).toUpperCase()]).filter(Boolean);
      if (!days.length) throw new ToolInputError('Für rhythmus "woechentlich" bitte tage angeben, z. B. ["MO","DO"]');
    }
    return { time, date: null, days, label: `${describeDays(days)} um ${time} Uhr` };
  }
  throw new ToolInputError('Bitte wiederholung, zeitpunkt oder in_minuten angeben');
}

function shiftDaysBack(days) {
  if (!days) return null;
  return days.map((d) => WEEK[(WEEK.indexOf(d) + 6) % 7]);
}

/**
 * Lichtwecker: Das Licht soll zur Uhrzeit die Zielhelligkeit erreichen und vorher langsam
 * heller werden. Home Assistant kann das selbst (transition), Tuya bekommt Zwischenschritte.
 */
function wakeLightPlan(timing, cmd) {
  const total = Math.round(cmd.transitionSec / 60);
  const end = minutesOf(timing.time);
  let start = end - total;
  let { days, date } = timing;
  if (start < 0) {
    if (date) throw new ToolInputError('Der Lichtwecker würde vor Mitternacht beginnen; bitte eine spätere Uhrzeit wählen');
    days = shiftDaysBack(days || WEEK);
    start += 1440;
  }
  const target = cmd.brightness || 100;
  const count = clamp(Math.round(total / 5) + 1, 2, 7);
  const steps = [];
  for (let i = 0; i < count; i += 1) {
    const minute = Math.round(start + (total * i) / (count - 1));
    const fraction = (i + 1) / count;
    const stepCmd = { action: 'an', brightness: Math.max(1, Math.round(target * fraction)) };
    if (cmd.kelvin || i < count - 1) stepCmd.kelvin = i < count - 1 ? 2700 : cmd.kelvin;
    if (cmd.color && i === count - 1) stepCmd.color = cmd.color;
    steps.push({ time: clockOf(minute), cmd: stepCmd });
  }
  return { start: clockOf(start), days, date, steps };
}

class SmartHome {
  constructor({ config, http, log, now = () => Date.now() }) {
    this.config = config;
    this.log = log;
    this.now = now;
    this.adapters = [];
    if (config.tuyaAccessId && config.tuyaAccessSecret) this.adapters.push(new TuyaAdapter({ config, http, log, now }));
    if (config.homeAssistantUrl && config.homeAssistantToken) this.adapters.push(new HomeAssistantAdapter({ config, http, log, now }));
  }

  get configured() {
    return this.adapters.length > 0;
  }

  adapter(name) {
    return this.adapters.find((a) => a.name === name) || null;
  }

  requireConfigured() {
    if (!this.configured) throw new ServiceError(NOT_CONFIGURED);
  }

  /** Alle Geräte aller Anbindungen. Fällt eine aus, kommen die anderen trotzdem. */
  async devices() {
    this.requireConfigured();
    const results = await Promise.allSettled(this.adapters.map((a) => a.devices()));
    const devices = [];
    const errors = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') devices.push(...result.value);
      else errors.push({ adapter: this.adapters[i].name, error: result.reason });
    });
    if (!devices.length && errors.length) throw errors[0].error;
    for (const { adapter, error } of errors) this.log.warn(`Smart Home (${adapter}) nicht erreichbar: ${error.message}`);
    return { devices, errors: errors.map((e) => `${e.adapter === 'ha' ? 'Home Assistant' : 'Tuya'}: ${e.error.message}`) };
  }

  resolve(devices, query) {
    return resolveTargets(devices, query, { defaultRoom: this.config.echoRoom });
  }

  adapterOf(device) {
    const adapter = this.adapter(device.adapter);
    if (!adapter) throw new ServiceError(`Keine Anbindung für ${device.name}`);
    return adapter;
  }

  adapterForScheduleId(id) {
    const name = String(id || '').startsWith('ha:') ? 'ha' : String(id || '').startsWith('tuya:') ? 'tuya' : null;
    const adapter = name && this.adapter(name);
    if (!adapter) throw new ToolInputError('Unbekannte Zeitplan-id; erst zeitplaene_abrufen nutzen');
    return adapter;
  }

  describe(device) {
    return this.adapterOf(device).describe(device);
  }

  control(device, cmd) {
    return this.adapterOf(device).control(device, cmd);
  }

  /** Legt einen Zeitplan an; bei "in X Minuten" bevorzugt den Countdown des Geräts. */
  async schedule(device, cmd, timing, { timeZone, alias }) {
    const adapter = this.adapterOf(device);
    if (timing.relativeSec && !cmd.transitionSec && (await adapter.countdown(device, cmd, timing.relativeSec))) {
      return { id: null, countdown: true };
    }
    if (cmd.transitionSec && cmd.action === 'an' && device.type === 'licht') {
      const wake = wakeLightPlan(timing, cmd);
      if (adapter.name === 'tuya') {
        return adapter.createSchedule(device, { steps: wake.steps, days: wake.days, date: wake.date, alias }, { timeZone });
      }
      return adapter.createSchedule(device, { time: wake.start, days: wake.days, date: wake.date, cmd, alias }, { timeZone });
    }
    return adapter.createSchedule(device, { time: timing.time, days: timing.days, date: timing.date, cmd, alias }, { timeZone });
  }

  /** Echo-Geräte über Home Assistant (Integration "Alexa Devices"). */
  async alexaDevices() {
    const ha = this.adapter('ha');
    if (!ha) {
      throw new ServiceError('Alexa-Befehle gehen nur über Home Assistant mit der Integration "Alexa Devices"; die README beschreibt die Einrichtung.');
    }
    const list = await ha.alexaDevices();
    if (!list.length) throw new ServiceError('In Home Assistant ist kein Echo-Gerät eingebunden (Integration "Alexa Devices" fehlt).');
    return list;
  }

  async alexaCommand(text, deviceName) {
    const list = await this.alexaDevices();
    const wanted = deviceName || this.config.alexaDevice;
    let device = list[0];
    if (wanted) {
      const resolved = resolveTargets(list.map((d) => Object.assign({ type: 'alexa', nativeId: d.id }, d)), wanted);
      if (resolved.devices && resolved.devices.length) device = list.find((d) => d.id === resolved.devices[0].id);
      else if (deviceName) throw new ToolInputError(`Echo "${deviceName}" nicht gefunden. Vorhanden: ${list.map((d) => d.name).join(', ')}`);
    } else if (list.length > 1 && !this.config.alexaDevice) {
      this.log.debug('Mehrere Echos, nehme das erste. ALEXA_GERAET legt das Standardgerät fest.');
    }
    await this.adapter('ha').alexaCommand(device, text);
    return device;
  }
}

module.exports = { NOT_CONFIGURED, SmartHome, describeDays, planTiming, smartHomeConfigured, wakeLightPlan };
