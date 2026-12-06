'use strict';

const crypto = require('crypto');
const { HttpError } = require('../http');
const { ServiceError, ToolInputError } = require('../errors');
const { germanNumber, mapLimit } = require('./util');

// Home Assistant als zusätzliche Smart-Home-Anbindung über die REST-API mit einem
// langlebigen Zugangstoken. Geräte kommen mit Räumen über /api/template, geschaltet wird über
// /api/services, Zeitpläne sind Automationen (Config-API, Admin-Token nötig), der Stromverlauf
// kommt aus /api/history. Mit der Integration "Alexa Devices" führt Home Assistant außerdem
// Sprachbefehle auf einem Echo aus: So erreicht Claude auch Geräte, die nur in Alexa stecken.

const MAIN_DOMAINS = ['light', 'switch', 'fan', 'cover', 'climate', 'scene', 'script', 'input_boolean', 'media_player', 'lock', 'vacuum', 'button', 'valve'];
const SENSOR_CLASSES = ['temperature', 'humidity', 'power', 'energy', 'battery', 'illuminance', 'carbon_dioxide'];
const BINARY_CLASSES = ['door', 'window', 'opening', 'garage_door', 'motion', 'occupancy', 'presence', 'moisture', 'smoke', 'lock'];

const DEVICE_TEMPLATE = `{%- set ns = namespace(out=[]) -%}
{%- for s in states -%}
{%- set dc = s.attributes.get('device_class', '') or '' -%}
{%- if s.domain in ${JSON.stringify(MAIN_DOMAINS)} or (s.domain == 'sensor' and dc in ${JSON.stringify(SENSOR_CLASSES)}) or (s.domain == 'binary_sensor' and dc in ${JSON.stringify(BINARY_CLASSES)}) -%}
{%- set ns.out = ns.out + [[s.entity_id, s.name, s.state, area_name(s.entity_id) or '', dc, s.attributes.get('unit_of_measurement', '') or '', s.attributes.get('brightness'), s.attributes.get('current_position'), s.attributes.get('current_temperature'), s.attributes.get('temperature')]] -%}
{%- endif -%}
{%- endfor -%}
{{ ns.out | tojson }}`;

const ALEXA_TEMPLATE = `{%- set ns = namespace(out=[]) -%}
{%- for e in integration_entities('alexa_devices') -%}
{%- set d = device_id(e) -%}
{%- if d -%}{%- set ns.out = ns.out + [[d, device_attr(d, 'name_by_user') or device_attr(d, 'name') or '', e, area_name(d) or '']] -%}{%- endif -%}
{%- endfor -%}
{{ ns.out | tojson }}`;

const DOMAIN_TYPES = {
  light: 'licht',
  fan: 'ventilator',
  cover: 'rollladen',
  climate: 'heizung',
  scene: 'szene',
  script: 'szene',
  button: 'szene',
  input_boolean: 'schalter',
  media_player: 'medien',
  lock: 'schloss',
  vacuum: 'staubsauger',
  valve: 'ventil',
  sensor: 'sensor',
  binary_sensor: 'sensor',
};

const CACHES = new Map();

function cacheFor(key) {
  if (!CACHES.has(key)) CACHES.set(key, { alexa: null, version: null });
  return CACHES.get(key);
}

function versionAtLeast(version, major, minor) {
  const match = /^(\d+)\.(\d+)/.exec(String(version || ''));
  if (!match) return false;
  return Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) >= minor);
}

const BINARY_TEXT = {
  door: ['offen', 'geschlossen'],
  window: ['offen', 'geschlossen'],
  opening: ['offen', 'geschlossen'],
  garage_door: ['offen', 'geschlossen'],
  motion: ['Bewegung', 'keine Bewegung'],
  occupancy: ['belegt', 'frei'],
  presence: ['anwesend', 'abwesend'],
  moisture: ['nass', 'trocken'],
  smoke: ['Rauch!', 'kein Rauch'],
  lock: ['offen', 'verriegelt'],
};

const STATE_TEXT = {
  on: 'an',
  off: 'aus',
  open: 'offen',
  closed: 'geschlossen',
  opening: 'öffnet',
  closing: 'schließt',
  locked: 'abgeschlossen',
  unlocked: 'aufgeschlossen',
  playing: 'spielt',
  paused: 'pausiert',
  idle: 'bereit',
  standby: 'Standby',
  heat: 'heizt',
  cool: 'kühlt',
  auto: 'automatisch',
  cleaning: 'saugt',
  docked: 'in der Station',
  returning: 'fährt zurück',
  unavailable: 'nicht erreichbar',
  unknown: 'unbekannt',
};

function isSensitive(device, cmd) {
  if (device.domain === 'lock' && cmd.action === 'oeffnen') return true;
  if (device.domain === 'cover' && ['garage', 'gate', 'door'].includes(device.deviceClass) && ['oeffnen', 'an'].includes(cmd.action)) return true;
  return false;
}

/** Dienstaufrufe für einen Befehl: [{ service: "light.turn_on", data }]. */
function buildHaCalls(device, cmd) {
  const target = device.nativeId;
  const domain = device.domain;
  const call = (service, data = {}) => ({ service, data: Object.assign({ entity_id: target }, data) });

  if (['scene', 'script'].includes(domain)) {
    if (!['starten', 'an'].includes(cmd.action)) throw new ToolInputError(`${device.name} lässt sich nur starten`);
    return [call(`${domain}.turn_on`)];
  }
  if (domain === 'button') return [call('button.press')];
  if (domain === 'sensor' || domain === 'binary_sensor') throw new ToolInputError(`${device.name} ist ein Sensor und lässt sich nicht schalten`);

  if (domain === 'cover') {
    if (cmd.position !== undefined) return [call('cover.set_cover_position', { position: cmd.position })];
    const map = { oeffnen: 'open_cover', an: 'open_cover', schliessen: 'close_cover', aus: 'close_cover', stoppen: 'stop_cover' };
    if (!map[cmd.action]) throw new ToolInputError(`${device.name}: öffnen, schließen, stoppen oder eine Position`);
    return [call(`cover.${map[cmd.action]}`)];
  }
  if (domain === 'valve') {
    const map = { oeffnen: 'open_valve', an: 'open_valve', schliessen: 'close_valve', aus: 'close_valve' };
    if (!map[cmd.action]) throw new ToolInputError(`${device.name}: öffnen oder schließen`);
    return [call(`valve.${map[cmd.action]}`)];
  }
  if (domain === 'lock') {
    const map = { schliessen: 'lock', aus: 'lock', oeffnen: 'unlock' };
    if (!map[cmd.action]) throw new ToolInputError(`${device.name}: abschließen oder aufschließen`);
    return [call(`lock.${map[cmd.action]}`)];
  }
  if (domain === 'vacuum') {
    const map = { starten: 'start', an: 'start', aus: 'return_to_base', stoppen: 'return_to_base' };
    if (!map[cmd.action]) throw new ToolInputError(`${device.name}: starten oder zurück zur Station`);
    return [call(`vacuum.${map[cmd.action]}`)];
  }
  if (domain === 'climate') {
    if (cmd.temperature !== undefined) return [call('climate.set_temperature', { temperature: cmd.temperature })];
    if (cmd.action === 'an' || cmd.action === 'aus') return [call(`climate.turn_${cmd.action === 'an' ? 'on' : 'off'}`)];
    throw new ToolInputError(`${device.name}: an, aus oder eine Temperatur`);
  }
  if (domain === 'light') {
    if (cmd.action === 'aus') return [call('light.turn_off', cmd.transitionSec ? { transition: cmd.transitionSec } : {})];
    if (cmd.action === 'umschalten') return [call('light.toggle')];
    if (cmd.action !== 'an') throw new ToolInputError(`${device.name}: an, aus oder umschalten`);
    const data = {};
    if (cmd.brightness !== undefined) data.brightness_pct = cmd.brightness;
    if (cmd.color) data.hs_color = [cmd.color.h, cmd.color.s];
    if (cmd.kelvin) data.color_temp_kelvin = cmd.kelvin;
    if (cmd.transitionSec) data.transition = cmd.transitionSec;
    return [call('light.turn_on', data)];
  }
  if (['switch', 'input_boolean', 'fan', 'media_player'].includes(domain)) {
    const service = { an: 'turn_on', aus: 'turn_off', umschalten: 'toggle', starten: 'turn_on' }[cmd.action];
    if (!service) throw new ToolInputError(`${device.name}: an, aus oder umschalten`);
    return [call(`${domain}.${service}`)];
  }
  throw new ToolInputError(`${device.name} kann ich nicht steuern`);
}

const WEEKDAYS = { mo: 'mon', di: 'tue', mi: 'wed', do: 'thu', fr: 'fri', sa: 'sat', so: 'sun' };

class HomeAssistantAdapter {
  constructor({ config, http, log, now = () => Date.now() }) {
    this.name = 'ha';
    this.config = config;
    this.http = http;
    this.log = log;
    this.now = now;
    this.baseUrl = String(config.homeAssistantUrl || '').replace(/\/+$/, '');
    this.cache = cacheFor(this.baseUrl);
    this.capabilities = { control: true, schedules: true, energy: true, alexa: true };
  }

  async api(method, path, { body, rawText = false, timeoutMs = 3500 } = {}) {
    try {
      return await this.http.request(`${this.baseUrl}${path}`, {
        method,
        body,
        timeoutMs,
        headers: { Authorization: `Bearer ${this.config.homeAssistantToken}`, Accept: rawText ? 'text/plain' : 'application/json' },
      });
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 401) throw new ServiceError('Home Assistant lehnt den Zugangstoken ab (HOME_ASSISTANT_TOKEN prüfen)');
        if (err.status === 403) throw new ServiceError('Home Assistant erlaubt das nur mit einem Token eines Administrators');
        if (err.status === 404) throw new ServiceError('Home Assistant kennt das nicht (Gerät oder Funktion fehlt)');
        const detail = err.body && (err.body.message || err.body);
        throw new ServiceError(`Home Assistant meldet einen Fehler${detail ? `: ${String(detail).slice(0, 200)}` : ''}`);
      }
      throw err;
    }
  }

  async template(template) {
    const text = await this.api('POST', '/api/template', { body: { template }, rawText: true });
    if (typeof text !== 'string') return text;
    return JSON.parse(text);
  }

  async version() {
    if (this.cache.version) return this.cache.version;
    try {
      const info = await this.api('GET', '/api/config');
      this.cache.version = (info && info.version) || 'unbekannt';
    } catch (err) {
      this.cache.version = 'unbekannt';
    }
    return this.cache.version;
  }

  toDevice(row) {
    const [entityId, name, state, area, deviceClass, unit, brightness, position, currentTemp, targetTemp] = row;
    const domain = entityId.split('.')[0];
    let type = DOMAIN_TYPES[domain] || 'geraet';
    if (domain === 'switch') type = deviceClass === 'outlet' ? 'steckdose' : 'schalter';
    return {
      id: `ha:${entityId}`,
      nativeId: entityId,
      adapter: this.name,
      domain,
      name: name || entityId,
      room: area || '',
      type,
      online: state !== 'unavailable',
      deviceClass,
      unit,
      state,
      attrs: { brightness, position, currentTemp, targetTemp },
      status: {},
    };
  }

  async devices() {
    let rows;
    try {
      rows = await this.template(DEVICE_TEMPLATE);
    } catch (err) {
      if (!(err instanceof ServiceError) && !(err instanceof SyntaxError)) throw err;
      this.log.debug(`HA-Vorlage nicht nutzbar (${err.message}), nehme /api/states`);
      const states = await this.api('GET', '/api/states');
      rows = (states || [])
        .filter((s) => {
          const domain = s.entity_id.split('.')[0];
          const dc = (s.attributes && s.attributes.device_class) || '';
          return MAIN_DOMAINS.includes(domain) || (domain === 'sensor' && SENSOR_CLASSES.includes(dc)) || (domain === 'binary_sensor' && BINARY_CLASSES.includes(dc));
        })
        .map((s) => {
          const a = s.attributes || {};
          return [s.entity_id, a.friendly_name, s.state, '', a.device_class || '', a.unit_of_measurement || '', a.brightness, a.current_position, a.current_temperature, a.temperature];
        });
    }
    const devices = (rows || []).map((row) => this.toDevice(row));
    const exclude = this.config.homeAssistantExclude || [];
    const filtered = devices.filter((d) => !exclude.some((pattern) => d.nativeId === pattern || d.nativeId.startsWith(pattern.replace(/\*$/, ''))));
    return filtered;
  }

  async describe(device) {
    const values = {};
    if (!device.online) return { text: 'nicht erreichbar', values };
    if (device.domain === 'binary_sensor') {
      const texts = BINARY_TEXT[device.deviceClass] || ['an', 'aus'];
      return { text: device.state === 'on' ? texts[0] : texts[1], values };
    }
    if (device.domain === 'sensor') {
      const n = Number(device.state);
      if (Number.isFinite(n)) {
        if (device.deviceClass === 'power') values.leistung_w = device.unit === 'kW' ? n * 1000 : n;
        if (device.deviceClass === 'temperature') values.temperatur = n;
        return { text: `${germanNumber(n)} ${device.unit || ''}`.trim(), values };
      }
      return { text: STATE_TEXT[device.state] || device.state, values };
    }
    const parts = [STATE_TEXT[device.state] || device.state];
    if (device.state === 'on' || device.state === 'off') values.an = device.state === 'on';
    if (device.domain === 'light' && device.state === 'on' && device.attrs.brightness !== null && device.attrs.brightness !== undefined) {
      const pct = Math.round((Number(device.attrs.brightness) / 255) * 100);
      parts.push(`${pct} %`);
      values.helligkeit = pct;
    }
    if (device.domain === 'cover' && device.attrs.position !== null && device.attrs.position !== undefined) parts.push(`Position ${device.attrs.position} %`);
    if (device.domain === 'climate') {
      if (device.attrs.currentTemp !== null && device.attrs.currentTemp !== undefined) parts.push(`${germanNumber(Number(device.attrs.currentTemp))} °C`);
      if (device.attrs.targetTemp !== null && device.attrs.targetTemp !== undefined) parts.push(`Soll ${germanNumber(Number(device.attrs.targetTemp))} °C`);
    }
    return { text: parts.join(', '), values };
  }

  async control(device, cmd) {
    if (isSensitive(device, cmd) && !this.config.smartHomeAllowSensitive) {
      throw new ToolInputError(`${device.name} öffne ich aus Sicherheitsgründen nicht per Sprache. Das lässt sich mit SMART_HOME_ALLOW_SENSITIVE=true erlauben.`);
    }
    for (const { service, data } of buildHaCalls(device, cmd)) {
      const [domain, name] = service.split('.');
      await this.api('POST', `/api/services/${domain}/${name}`, { body: data });
    }
    return { done: device.domain === 'scene' || device.domain === 'script' ? 'gestartet' : 'geschaltet' };
  }

  async countdown() {
    return false;
  }

  /** Automation für einen Zeitplan. plan wie bei Tuya; Lichtwecker nutzt transition. */
  async createSchedule(device, plan) {
    const version = await this.version();
    const modern = versionAtLeast(version, 2024, 10);
    const id = `claude_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const cmd = plan.cmd;
    const calls = buildHaCalls(device, cmd);
    const actions = calls.map(({ service, data }) => {
      const { entity_id: entityId, ...rest } = data;
      const step = modern ? { action: service } : { service };
      step.target = { entity_id: entityId };
      if (Object.keys(rest).length) step.data = rest;
      return step;
    });
    const trigger = modern ? { trigger: 'time', at: `${plan.time}:00` } : { platform: 'time', at: `${plan.time}:00` };
    const conditions = [];
    if (plan.date) {
      conditions.push({ condition: 'template', value_template: `{{ now().strftime('%Y-%m-%d') == '${plan.date}' }}` });
    } else if (plan.days && plan.days.length < 7) {
      conditions.push({ condition: 'time', weekday: plan.days.map((d) => WEEKDAYS[d]) });
    }
    const config = {
      id,
      alias: `Claude: ${plan.alias}`.slice(0, 120),
      description: `Von Claude per Sprachbefehl angelegt (${device.name}).${plan.date ? ' Einmalig.' : ''}`,
      mode: 'single',
    };
    if (modern) Object.assign(config, { triggers: [trigger], conditions, actions });
    else Object.assign(config, { trigger: [trigger], condition: conditions, action: actions });
    await this.api('POST', `/api/config/automation/config/${id}`, { body: config });
    return { id: `ha:${id}` };
  }

  async automationEntities() {
    const states = await this.api('GET', '/api/states');
    return (states || []).filter((s) => s.entity_id.startsWith('automation.'));
  }

  /** Von Claude angelegte Automationen (für das Gerät, falls angegeben). */
  async listSchedules(device) {
    const automations = (await this.automationEntities()).filter((s) => String((s.attributes && s.attributes.id) || '').startsWith('claude_'));
    const configs = await mapLimit(automations, 4, async (s) => {
      try {
        return await this.api('GET', `/api/config/automation/config/${s.attributes.id}`);
      } catch (err) {
        return null;
      }
    });
    const out = [];
    automations.forEach((s, i) => {
      const cfg = configs[i] || {};
      const text = JSON.stringify(cfg.actions || cfg.action || []);
      if (device && !text.includes(`"${device.nativeId}"`)) return;
      const trigger = (cfg.triggers || cfg.trigger || [])[0] || {};
      const conditions = cfg.conditions || cfg.condition || [];
      const weekday = (conditions.find((c) => c.condition === 'time') || {}).weekday;
      const dateCond = conditions.find((c) => c.condition === 'template' && /strftime/.test(c.value_template || ''));
      const reverse = Object.fromEntries(Object.entries(WEEKDAYS).map(([k, v]) => [v, k]));
      out.push({
        id: `ha:${s.attributes.id}`,
        device: device || null,
        alias: (s.attributes.friendly_name || cfg.alias || '').replace(/^Claude:\s*/, ''),
        times: [String(trigger.at || '').slice(0, 5)].filter(Boolean),
        date: dateCond ? (/'(\d{4}-\d{2}-\d{2})'/.exec(dateCond.value_template) || [])[1] || null : null,
        days: weekday ? [].concat(weekday).map((d) => reverse[d]) : null,
        enabled: s.state === 'on',
        fromClaude: true,
      });
    });
    return out;
  }

  async entityForAutomation(id) {
    const automationId = id.replace(/^ha:/, '');
    const entity = (await this.automationEntities()).find((s) => s.attributes && s.attributes.id === automationId);
    return { automationId, entityId: entity && entity.entity_id };
  }

  async deleteSchedule(id) {
    const { automationId } = await this.entityForAutomation(id);
    if (!automationId.startsWith('claude_')) throw new ToolInputError('Nur Zeitpläne, die Claude angelegt hat, lassen sich löschen');
    await this.api('DELETE', `/api/config/automation/config/${automationId}`);
  }

  async setScheduleEnabled(id, enabled) {
    const { entityId } = await this.entityForAutomation(id);
    if (!entityId) throw new ToolInputError('Diesen Zeitplan gibt es nicht mehr');
    await this.api('POST', `/api/services/automation/turn_${enabled ? 'on' : 'off'}`, { body: { entity_id: entityId } });
  }

  supportsPower(device) {
    return device.domain === 'sensor' && device.deviceClass === 'power';
  }

  async powerHistory(device, from, to) {
    const start = new Date(from - 6 * 3600000).toISOString();
    const path = `/api/history/period/${encodeURIComponent(start)}?filter_entity_id=${encodeURIComponent(device.nativeId)}&end_time=${encodeURIComponent(new Date(to).toISOString())}&minimal_response&no_attributes`;
    const data = await this.api('GET', path, { timeoutMs: 5000 });
    const series = (Array.isArray(data) && data[0]) || [];
    const factor = device.unit === 'kW' ? 1000 : 1;
    const all = series
      .map((entry) => ({ t: Date.parse(entry.last_changed || entry.last_updated), w: Number(entry.state) * factor }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.w))
      .sort((a, b) => a.t - b.t);
    const beforeList = all.filter((p) => p.t <= from);
    return {
      points: all.filter((p) => p.t > from && p.t <= to),
      before: beforeList.length ? beforeList[beforeList.length - 1] : null,
      deviceEnergyKwh: null,
      truncated: false,
      current: Number.isFinite(Number(device.state)) ? Number(device.state) * factor : null,
    };
  }

  /** Echo-Geräte aus der Home-Assistant-Integration "Alexa Devices". */
  async alexaDevices() {
    if (this.cache.alexa && this.now() - this.cache.alexa.at < 10 * 60 * 1000) return this.cache.alexa.list;
    const rows = await this.template(ALEXA_TEMPLATE);
    const byId = new Map();
    for (const [deviceId, name, entity, area] of rows || []) {
      if (!byId.has(deviceId)) byId.set(deviceId, { id: deviceId, name, room: area, entities: [] });
      byId.get(deviceId).entities.push(entity);
    }
    const list = Array.from(byId.values());
    this.cache.alexa = { list, at: this.now() };
    return list;
  }

  async alexaCommand(device, text) {
    await this.api('POST', '/api/services/alexa_devices/send_text_command', { body: { device_id: device.id, text_command: text } });
  }
}

module.exports = { HomeAssistantAdapter, buildHaCalls, versionAtLeast, _caches: CACHES };
