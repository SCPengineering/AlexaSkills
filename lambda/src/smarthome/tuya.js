'use strict';

const { ServiceError, ToolInputError } = require('../errors');
const { offsetMinutes } = require('../time');
const { TuyaClient, TuyaError } = require('./tuya-client');
const { clamp, germanNumber, mapLimit, within } = require('./util');

// Tuya-Anbindung über die Tuya Cloud (Smart Life, Tuya Smart und Geräte, die dorthin umgezogen
// sind, etwa LEDVANCE SMART+ WiFi). Geräte, Zustände und Befehle nutzen den Standard-Befehlssatz
// ("standard instruction set"); Zeitpläne liegen als Timer direkt auf dem Gerät bzw. in der
// Tuya Cloud und laufen ohne Alexa weiter. Der Stromverlauf kommt aus den Geräteprotokollen.

const CATEGORY_TYPES = {
  dj: 'licht',
  dd: 'licht',
  xdd: 'licht',
  fwd: 'licht',
  dc: 'licht',
  tgq: 'licht',
  tgkg: 'licht',
  gyd: 'licht',
  fsd: 'licht',
  tyndj: 'licht',
  sxd: 'licht',
  cz: 'steckdose',
  pc: 'steckdose',
  wkcz: 'steckdose',
  kg: 'schalter',
  tdq: 'schalter',
  dlq: 'schalter',
  cl: 'rollladen',
  clkg: 'rollladen',
  wk: 'heizung',
  wkf: 'heizung',
  qn: 'heizung',
  kt: 'klima',
  fs: 'ventilator',
  fskg: 'ventilator',
  wsdcg: 'sensor',
  mcs: 'sensor',
  pir: 'sensor',
  ywbj: 'sensor',
  rqbj: 'sensor',
  sj: 'sensor',
  co2bj: 'sensor',
  pm25: 'sensor',
  ldcg: 'sensor',
  hps: 'sensor',
  zndb: 'sensor',
  sd: 'staubsauger',
};

// Übliche Nachkommastellen, falls die Gerätebeschreibung (specification) fehlt.
const DEFAULT_SCALES = { cur_power: 1, cur_voltage: 1, cur_current: 0, add_ele: 3, va_temperature: 1, va_humidity: 0, humidity_value: 0, bright_value_v2: 0 };

const DEVICE_TTL = 60 * 1000;
const SPEC_TTL = 12 * 60 * 60 * 1000;
const ROOM_TTL = 60 * 60 * 1000;
const CACHES = new Map();

function cacheFor(key) {
  if (!CACHES.has(key)) CACHES.set(key, { devices: null, rooms: null, roomsPromise: null, specs: new Map() });
  return CACHES.get(key);
}

function parseValues(values) {
  if (!values) return {};
  if (typeof values === 'object') return values;
  try {
    return JSON.parse(values);
  } catch (err) {
    return {};
  }
}

function statusMap(list) {
  const map = {};
  for (const entry of list || []) {
    if (entry && entry.code) map[entry.code] = entry.value;
  }
  return map;
}

function deviceType(category, status) {
  if (CATEGORY_TYPES[category]) return CATEGORY_TYPES[category];
  if ('switch_led' in status) return 'licht';
  if ('control' in status || 'percent_control' in status) return 'rollladen';
  if ('temp_set' in status) return 'heizung';
  if ('cur_power' in status) return 'steckdose';
  if (Object.keys(status).some((code) => /^switch(_\d+)?$/.test(code))) return 'schalter';
  if ('va_temperature' in status || 'doorcontact_state' in status || 'pir' in status) return 'sensor';
  return 'geraet';
}

function specEntry(spec, code, kind = 'functions') {
  const list = (spec && spec[kind]) || [];
  return list.find((entry) => entry.code === code) || null;
}

function scaleOf(spec, code) {
  const entry = specEntry(spec, code, 'status') || specEntry(spec, code, 'functions');
  const values = entry ? parseValues(entry.values) : {};
  if (Number.isFinite(Number(values.scale))) return Number(values.scale);
  return DEFAULT_SCALES[code] !== undefined ? DEFAULT_SCALES[code] : null;
}

function scaled(spec, code, value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const scale = scaleOf(spec, code);
  if (scale !== null) return n / 10 ** scale;
  // Temperaturen ohne Angabe: Werte über 60 sind fast immer Zehntelgrad.
  if (/temp/.test(code) && Math.abs(n) > 60) return n / 10;
  return n;
}

function rangeOf(spec, code, fallback) {
  const entry = specEntry(spec, code, 'functions') || specEntry(spec, code, 'status');
  const values = entry ? parseValues(entry.values) : {};
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    min: num(values.min, fallback.min),
    max: num(values.max, fallback.max),
    scale: num(values.scale, fallback.scale || 0),
    step: num(values.step, 1),
    range: Array.isArray(values.range) ? values.range : fallback.range || null,
    values,
  };
}

function functionCodes(spec, status) {
  const fromSpec = ((spec && spec.functions) || []).map((entry) => entry.code);
  return fromSpec.length ? fromSpec : Object.keys(status || {});
}

function switchCodes(codes) {
  if (codes.includes('switch_led')) return ['switch_led'];
  const numbered = codes.filter((code) => /^switch_\d+$/.test(code));
  if (numbered.length) return numbered;
  if (codes.includes('switch')) return ['switch'];
  return codes.filter((code) => /^switch_usb\d+$/.test(code));
}

function isOn(status) {
  const codes = Object.keys(status);
  const switches = switchCodes(codes);
  if (!switches.length) return null;
  return switches.some((code) => status[code] === true);
}

function percentOf(value, range) {
  if (!Number.isFinite(Number(value))) return null;
  return clamp(Math.round(((Number(value) - range.min) / (range.max - range.min)) * 100), 0, 100);
}

function valueFor(percent, range) {
  const raw = range.min + ((range.max - range.min) * percent) / 100;
  const step = range.step > 0 ? range.step : 1;
  return clamp(Math.round(raw / step) * step, range.min, range.max);
}

function colourCode(codes) {
  if (codes.includes('colour_data_v2')) return 'colour_data_v2';
  if (codes.includes('colour_data')) return 'colour_data';
  return null;
}

function parseColour(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (err) {
    return null;
  }
}

/** Zustand eines Geräts in Worten, plus Messwerte für Rückfragen. */
function describeTuyaState(device, spec) {
  const s = device.status;
  if (!device.online) return { text: 'offline', values: {} };
  const parts = [];
  const values = {};
  const on = isOn(s);
  if (on !== null) {
    parts.push(on ? 'an' : 'aus');
    values.an = on;
  }
  if (on && device.type === 'licht') {
    const brightCode = 'bright_value_v2' in s ? 'bright_value_v2' : 'bright_value' in s ? 'bright_value' : null;
    if (s.work_mode === 'colour') {
      parts.push('farbig');
    } else if (brightCode) {
      const range = rangeOf(spec, brightCode, brightCode === 'bright_value_v2' ? { min: 10, max: 1000 } : { min: 25, max: 255 });
      const pct = percentOf(s[brightCode], range);
      if (pct !== null) {
        parts.push(`${pct} %`);
        values.helligkeit = pct;
      }
    }
  }
  if ('percent_state' in s || 'percent_control' in s) {
    const pos = Number('percent_state' in s ? s.percent_state : s.percent_control);
    if (Number.isFinite(pos)) {
      parts.push(`Position ${pos} %`);
      values.position = pos;
    }
  }
  if ('cur_power' in s) {
    const watt = scaled(spec, 'cur_power', s.cur_power);
    if (watt !== null) {
      parts.push(`${germanNumber(watt)} W`);
      values.leistung_w = watt;
    }
  }
  for (const code of ['va_temperature', 'temp_current']) {
    if (code in s) {
      const temp = scaled(spec, code, s[code]);
      if (temp !== null) {
        parts.push(`${germanNumber(temp)} °C`);
        values.temperatur = temp;
        break;
      }
    }
  }
  if ('temp_set' in s) {
    const target = scaled(spec, 'temp_set', s.temp_set);
    if (target !== null) {
      parts.push(`Soll ${germanNumber(target)} °C`);
      values.soll_temperatur = target;
    }
  }
  for (const code of ['va_humidity', 'humidity_value']) {
    if (code in s) {
      const hum = scaled(spec, code, s[code]);
      if (hum !== null) {
        parts.push(`${germanNumber(hum, 0)} % Luftfeuchte`);
        values.luftfeuchte = hum;
        break;
      }
    }
  }
  if ('doorcontact_state' in s) parts.push(s.doorcontact_state ? 'offen' : 'geschlossen');
  if ('pir' in s) parts.push(s.pir === 'pir' ? 'Bewegung' : 'keine Bewegung');
  if ('battery_percentage' in s) parts.push(`Akku ${s.battery_percentage} %`);
  return { text: parts.join(', ') || 'unbekannt', values };
}

/** Übersetzt einen Befehl in Tuya-Befehle (Standard-Befehlssatz). */
function buildTuyaCommands(device, spec, cmd) {
  const s = device.status || {};
  const codes = functionCodes(spec, s);
  const out = [];
  const switches = switchCodes(codes);
  const push = (code, value) => out.push({ code, value });

  if (cmd.action === 'starten') throw new ToolInputError(`${device.name} ist keine Szene`);

  if (['oeffnen', 'schliessen', 'stoppen'].includes(cmd.action) || (device.type === 'rollladen' && ['an', 'aus'].includes(cmd.action))) {
    const map = { oeffnen: 'open', an: 'open', schliessen: 'close', aus: 'close', stoppen: 'stop' };
    if (codes.includes('control')) {
      push('control', map[cmd.action]);
    } else if (codes.includes('percent_control') && cmd.action !== 'stoppen') {
      push('percent_control', map[cmd.action] === 'open' ? 100 : 0);
    } else if (codes.includes('switch') || switches.length) {
      for (const code of switches.length ? switches : ['switch']) push(code, map[cmd.action] === 'open');
    } else {
      throw new ToolInputError(`${device.name} lässt sich nicht öffnen oder schließen`);
    }
    return out;
  }

  if (cmd.position !== undefined) {
    if (!codes.includes('percent_control')) throw new ToolInputError(`${device.name} kann keine Position anfahren`);
    push('percent_control', cmd.position);
  }

  if (cmd.temperature !== undefined) {
    if (!codes.includes('temp_set')) throw new ToolInputError(`${device.name} hat keine einstellbare Temperatur`);
    const range = rangeOf(spec, 'temp_set', { min: 5, max: 35, scale: scaleOf(spec, 'temp_set') || 0 });
    const factor = 10 ** range.scale;
    const value = clamp(Math.round(cmd.temperature * factor), range.min, range.max);
    if (codes.includes('switch') && s.switch === false) push('switch', true);
    push('temp_set', value);
  }

  if (cmd.action === 'an' || cmd.action === 'aus' || cmd.action === 'umschalten') {
    if (!switches.length) {
      if (cmd.position !== undefined || cmd.temperature !== undefined) return out;
      throw new ToolInputError(`${device.name} lässt sich nicht ein- und ausschalten`);
    }
    let target = cmd.action === 'an';
    if (cmd.action === 'umschalten') target = !isOn(s);
    for (const code of switches) push(code, target);
    if (!target) return out;
  }

  const brightCode = codes.includes('bright_value_v2') ? 'bright_value_v2' : codes.includes('bright_value') ? 'bright_value' : null;
  const tempCode = codes.includes('temp_value_v2') ? 'temp_value_v2' : codes.includes('temp_value') ? 'temp_value' : null;
  const colCode = colourCode(codes);

  if (cmd.color) {
    if (!colCode) throw new ToolInputError(`${device.name} kann keine Farben`);
    const range = rangeOf(spec, colCode, {});
    const vMax = (range.values.v && range.values.v.max) || (colCode === 'colour_data_v2' ? 1000 : 255);
    const sMax = (range.values.s && range.values.s.max) || (colCode === 'colour_data_v2' ? 1000 : 255);
    let brightness = cmd.brightness;
    if (brightness === undefined) {
      const current = parseColour(s[colCode]);
      brightness = current && current.v ? clamp(Math.round((current.v / vMax) * 100), 10, 100) : 100;
    }
    if (codes.includes('work_mode')) push('work_mode', 'colour');
    push(colCode, { h: cmd.color.h, s: Math.round((cmd.color.s / 100) * sMax), v: Math.max(1, Math.round((brightness / 100) * vMax)) });
    return out;
  }

  if (cmd.kelvin) {
    if (!tempCode) {
      if (!brightCode) throw new ToolInputError(`${device.name} kann keine Lichtfarbe einstellen`);
    } else {
      const range = rangeOf(spec, tempCode, tempCode === 'temp_value_v2' ? { min: 0, max: 1000 } : { min: 0, max: 255 });
      if (codes.includes('work_mode')) push('work_mode', 'white');
      push(tempCode, valueFor(clamp(((cmd.kelvin - 2700) / (6500 - 2700)) * 100, 0, 100), range));
    }
  }

  if (cmd.brightness !== undefined) {
    if (s.work_mode === 'colour' && colCode && !cmd.kelvin) {
      const current = parseColour(s[colCode]) || { h: 0, s: 0 };
      const range = rangeOf(spec, colCode, {});
      const vMax = (range.values.v && range.values.v.max) || (colCode === 'colour_data_v2' ? 1000 : 255);
      push(colCode, { h: current.h || 0, s: current.s || 0, v: Math.max(1, Math.round((cmd.brightness / 100) * vMax)) });
    } else if (brightCode) {
      const range = rangeOf(spec, brightCode, brightCode === 'bright_value_v2' ? { min: 10, max: 1000 } : { min: 25, max: 255 });
      if (codes.includes('work_mode') && s.work_mode && s.work_mode !== 'white' && !cmd.kelvin) push('work_mode', 'white');
      push(brightCode, valueFor(cmd.brightness, range));
    } else {
      throw new ToolInputError(`${device.name} lässt sich nicht dimmen`);
    }
  }

  if (!out.length) throw new ToolInputError(`Für ${device.name} weiß ich nicht, was ich schalten soll`);
  return out;
}

function countdownCode(codes) {
  if (codes.includes('countdown_1')) return 'countdown_1';
  if (codes.includes('countdown')) return 'countdown';
  return null;
}

/** "+01:00" für die Zeitzone zum Zeitpunkt date. */
function offsetString(date, timeZone) {
  const minutes = offsetMinutes(date, timeZone);
  const sign = minutes >= 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const WEEKDAY_ORDER = ['so', 'mo', 'di', 'mi', 'do', 'fr', 'sa'];

/** Tuya-"loops": sieben Ziffern von Sonntag bis Samstag. */
function loopsFor(days) {
  if (!days) return '1111111';
  return WEEKDAY_ORDER.map((day) => (days.includes(day) ? '1' : '0')).join('');
}

function daysFromLoops(loops) {
  if (!loops || !/^[01]{7}$/.test(loops) || loops === '0000000') return null;
  return WEEKDAY_ORDER.filter((day, i) => loops[i] === '1');
}

class TuyaAdapter {
  constructor({ config, http, log, now = () => Date.now(), client }) {
    this.name = 'tuya';
    this.config = config;
    this.log = log;
    this.now = now;
    this.client = client || new TuyaClient({ http, clientId: config.tuyaAccessId, secret: config.tuyaAccessSecret, region: config.tuyaRegion, now });
    this.cache = cacheFor(this.client.cacheKey);
    this.capabilities = { control: true, schedules: true, energy: true };
  }

  async fetchDeviceList() {
    const all = [];
    let lastRowKey;
    try {
      for (let page = 0; page < 10; page += 1) {
        const result = await this.client.request('GET', '/v1.0/iot-01/associated-users/devices', { query: { size: 50, last_row_key: lastRowKey } });
        const devices = (result && (result.devices || result.list)) || (Array.isArray(result) ? result : []);
        all.push(...devices);
        if (!result || !result.has_more || !result.last_row_key || result.last_row_key === lastRowKey) break;
        lastRowKey = result.last_row_key;
      }
      return all;
    } catch (err) {
      if (!(err instanceof TuyaError) || !this.config.tuyaUid) throw err;
      const result = await this.client.request('GET', `/v1.0/users/${encodeURIComponent(this.config.tuyaUid)}/devices`);
      return Array.isArray(result) ? result : (result && (result.devices || result.list)) || [];
    }
  }

  async fetchStatuses(ids) {
    const map = new Map();
    const chunks = [];
    for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));
    await mapLimit(chunks, 3, async (chunk) => {
      try {
        const result = await this.client.request('GET', '/v1.0/iot-03/devices/status', { query: { device_ids: chunk.join(',') } });
        for (const entry of result || []) map.set(entry.id, entry.status || []);
      } catch (err) {
        if (!(err instanceof TuyaError)) throw err;
        await mapLimit(chunk, 4, async (id) => {
          try {
            map.set(id, (await this.client.request('GET', `/v1.0/iot-03/devices/${id}/status`)) || []);
          } catch (inner) {
            this.log.debug(`Tuya-Status ${id}: ${inner.message}`);
          }
        });
      }
    });
    return map;
  }

  /** Räume und Szenen aus den Tuya-Haushalten. Freiwillig: Fehler lassen sie nur weg. */
  async fetchHomes(uids) {
    const rooms = new Map();
    const scenes = [];
    const homes = [];
    for (const uid of uids) {
      const list = await this.client.request('GET', `/v1.0/users/${encodeURIComponent(uid)}/homes`);
      for (const home of list || []) homes.push(home);
    }
    await mapLimit(homes, 2, async (home) => {
      const homeId = home.home_id || home.id;
      const [info, sceneList] = await Promise.all([
        this.client.request('GET', `/v1.0/homes/${homeId}/rooms`).catch(() => null),
        this.client.request('GET', `/v1.0/homes/${homeId}/scenes`).catch(() => null),
      ]);
      const roomList = (info && (info.rooms || info)) || [];
      await mapLimit(Array.isArray(roomList) ? roomList : [], 4, async (room) => {
        const devices = await this.client.request('GET', `/v1.0/homes/${homeId}/rooms/${room.room_id}/devices`).catch(() => null);
        for (const dev of (Array.isArray(devices) ? devices : (devices && devices.devices) || [])) rooms.set(dev.id || dev.dev_id, room.name);
      });
      const sceneEntries = Array.isArray(sceneList) ? sceneList : (sceneList && sceneList.scenes) || [];
      for (const scene of sceneEntries) {
        if (scene && (scene.scene_id || scene.id) && scene.enabled !== false) {
          scenes.push({ homeId, sceneId: scene.scene_id || scene.id, name: scene.name });
        }
      }
    });
    return { rooms, scenes, at: this.now() };
  }

  async homesInfo(uids) {
    const cache = this.cache;
    if (cache.rooms && this.now() - cache.rooms.at < ROOM_TTL) return cache.rooms;
    if (!cache.roomsPromise) {
      cache.roomsPromise = this.fetchHomes(uids)
        .catch((err) => {
          this.log.debug(`Tuya-Räume nicht verfügbar: ${err.message}`);
          return { rooms: new Map(), scenes: [], at: this.now() };
        })
        .then((info) => {
          cache.rooms = info;
          cache.roomsPromise = null;
          return info;
        });
    }
    // Beim ersten Mal höchstens kurz warten; der Rest kommt beim nächsten Aufruf.
    return within(cache.roomsPromise, 1500, cache.rooms || { rooms: new Map(), scenes: [], at: 0 });
  }

  async spec(id) {
    const cached = this.cache.specs.get(id);
    if (cached && this.now() - cached.at < SPEC_TTL) return cached.spec;
    try {
      const spec = await this.client.request('GET', `/v1.0/iot-03/devices/${id}/specification`);
      this.cache.specs.set(id, { spec, at: this.now() });
      return spec;
    } catch (err) {
      if (!(err instanceof TuyaError)) throw err;
      this.log.debug(`Tuya-Spezifikation ${id}: ${err.message}`);
      return null;
    }
  }

  /** Alle Geräte mit aktuellem Zustand, als allgemeine Smart-Home-Geräte. */
  async devices({ withStatus = true } = {}) {
    const cache = this.cache;
    let list;
    if (cache.devices && this.now() - cache.devices.at < DEVICE_TTL) {
      list = cache.devices.list;
    } else {
      list = await this.fetchDeviceList();
      cache.devices = { list, at: this.now() };
    }
    const uids = Array.from(new Set(list.map((d) => d.uid).filter(Boolean)));
    const [statuses, homes] = await Promise.all([
      withStatus && list.some((d) => !Array.isArray(d.status)) ? this.fetchStatuses(list.map((d) => d.id)) : Promise.resolve(new Map()),
      uids.length ? this.homesInfo(uids) : Promise.resolve({ rooms: new Map(), scenes: [] }),
    ]);
    const devices = list.map((raw) => {
      const status = statusMap(statuses.get(raw.id) || raw.status);
      return {
        id: `tuya:${raw.id}`,
        nativeId: raw.id,
        adapter: this.name,
        name: raw.name || raw.product_name || raw.id,
        room: homes.rooms.get(raw.id) || '',
        type: deviceType(raw.category, status),
        online: raw.online !== false,
        category: raw.category,
        status,
      };
    });
    for (const scene of homes.scenes || []) {
      devices.push({
        id: `tuya-szene:${scene.homeId}:${scene.sceneId}`,
        nativeId: scene.sceneId,
        adapter: this.name,
        name: scene.name,
        room: '',
        type: 'szene',
        online: true,
        scene,
        status: {},
      });
    }
    return devices;
  }

  async describe(device) {
    if (device.type === 'szene') return { text: 'Szene', values: {} };
    const spec = this.cache.specs.get(device.nativeId);
    return describeTuyaState(device, spec ? spec.spec : null);
  }

  async control(device, cmd) {
    if (device.type === 'szene') {
      if (!['starten', 'an'].includes(cmd.action)) throw new ToolInputError(`${device.name} ist eine Szene und lässt sich nur starten`);
      await this.client.request('POST', `/v1.0/homes/${device.scene.homeId}/scenes/${device.scene.sceneId}/trigger`);
      return { done: 'gestartet' };
    }
    if (!device.online) throw new ServiceError(`${device.name} ist offline`);
    const spec = await this.spec(device.nativeId);
    const commands = buildTuyaCommands(device, spec, cmd);
    await this.client.request('POST', `/v1.0/iot-03/devices/${device.nativeId}/commands`, { body: { commands } });
    if (cmd.transitionSec) return { done: 'geschaltet', hinweis: 'Tuya-Geräte schalten sofort; sanftes Hochdimmen geht nur als Zeitplan.' };
    return { done: 'geschaltet' };
  }

  /** Countdown auf dem Gerät ("in 30 Minuten aus"), falls es das kann und der Zustand wechselt. */
  async countdown(device, cmd, seconds) {
    if (!['an', 'aus'].includes(cmd.action) || cmd.brightness !== undefined || cmd.color || cmd.kelvin) return false;
    const spec = await this.spec(device.nativeId);
    const codes = functionCodes(spec, device.status);
    const code = countdownCode(codes);
    const on = isOn(device.status);
    if (!code || on === null || on === (cmd.action === 'an')) return false;
    const range = rangeOf(spec, code, { min: 0, max: 86400 });
    if (seconds > range.max) return false;
    await this.client.request('POST', `/v1.0/iot-03/devices/${device.nativeId}/commands`, { body: { commands: [{ code, value: Math.round(seconds) }] } });
    return true;
  }

  /**
   * Zeitplan auf dem Gerät: plan = { time: "HH:MM", days: ["mo", ...] | null, date: "YYYY-MM-DD" | null,
   * steps: [{ time, cmd }] (Lichtwecker), cmd, alias }.
   */
  async createSchedule(device, plan, { timeZone }) {
    if (device.type === 'szene') throw new ToolInputError('Szenen lassen sich nicht als Zeitplan auf einem Gerät anlegen');
    const spec = await this.spec(device.nativeId);
    const steps = plan.steps || [{ time: plan.time, cmd: plan.cmd }];
    const instruct = steps.map((step) => {
      const entry = { time: step.time, functions: buildTuyaCommands(device, spec, step.cmd) };
      if (plan.date) entry.date = plan.date.replace(/-/g, '');
      return entry;
    });
    const body = {
      category: 'claude',
      loops: plan.date ? '0000000' : loopsFor(plan.days),
      time_zone: offsetString(new Date(this.now()), timeZone),
      timezone_id: timeZone,
      instruct,
    };
    if (plan.alias) body.alias_name = plan.alias.slice(0, 60);
    const result = await this.client.request('POST', `/v1.0/devices/${device.nativeId}/timers`, { body });
    const groupId = typeof result === 'string' || typeof result === 'number' ? String(result) : result && (result.group_id || result.id);
    return { id: groupId ? `tuya:${device.nativeId}:claude:${groupId}` : null };
  }

  async listSchedules(device) {
    if (device.type === 'szene') return [];
    const result = await this.client.request('GET', `/v1.0/devices/${device.nativeId}/timers`);
    const out = [];
    for (const block of Array.isArray(result) ? result : []) {
      const category = (block.category && (block.category.category || block.category)) || 'claude';
      const categoryOn = !block.category || block.category.status === undefined || Number(block.category.status) !== 0;
      for (const group of block.groups || []) {
        const timers = group.timers || [];
        if (!timers.length) continue;
        const first = timers[0];
        out.push({
          id: `tuya:${device.nativeId}:${typeof category === 'string' ? category : 'claude'}:${group.id}`,
          device,
          alias: first.alias_name || '',
          times: timers.map((t) => t.time),
          date: first.date && /^\d{8}$/.test(first.date) && first.loops === '0000000' ? `${first.date.slice(0, 4)}-${first.date.slice(4, 6)}-${first.date.slice(6, 8)}` : null,
          days: daysFromLoops(first.loops),
          functions: first.functions || [],
          enabled: categoryOn && timers.some((t) => Number(t.status) !== 0),
          fromClaude: category === 'claude',
        });
      }
    }
    return out;
  }

  parseScheduleId(id) {
    const match = /^tuya:([^:]+):([^:]+):(.+)$/.exec(id || '');
    if (!match) throw new ToolInputError('Unbekannte Zeitplan-id');
    return { deviceId: match[1], category: match[2], groupId: match[3] };
  }

  async deleteSchedule(id) {
    const { deviceId, category, groupId } = this.parseScheduleId(id);
    await this.client.request('DELETE', `/v1.0/devices/${deviceId}/timers/categories/${encodeURIComponent(category)}/groups/${encodeURIComponent(groupId)}`);
  }

  async setScheduleEnabled(id, enabled) {
    const { deviceId, category, groupId } = this.parseScheduleId(id);
    await this.client.request('PUT', `/v1.0/devices/${deviceId}/timers/categories/${encodeURIComponent(category)}/groups/${encodeURIComponent(groupId)}/status`, {
      body: { value: enabled ? '1' : '0' },
    });
  }

  supportsPower(device) {
    return device.type !== 'szene' && 'cur_power' in (device.status || {});
  }

  /**
   * Meldungen des Geräts aus dem Tuya-Protokoll (type 7 = Datenpunkt gemeldet), seitenweise.
   * truncated: nicht alles geladen (Seitenzahl oder Zeitbudget erreicht).
   */
  async fetchLogs(id, from, to, codes, { maxPages = 60, deadline = Infinity } = {}) {
    const out = [];
    let rowKey;
    let truncated = false;
    for (let page = 0; ; page += 1) {
      // Wanduhr statt this.now(): Das Zeitbudget ist echte Laufzeit.
      if (page >= maxPages || Date.now() > deadline) {
        truncated = true;
        break;
      }
      const result = await this.client.request('GET', `/v1.0/devices/${id}/logs`, {
        query: { codes, end_time: Math.round(to), query_type: 1, size: 100, start_row_key: rowKey, start_time: Math.round(from), type: 7 },
        timeoutMs: 3000,
      });
      const logs = (result && result.logs) || [];
      out.push(...logs);
      const nextKey = result && (result.next_row_key || null);
      if (!result || !result.has_next || !nextKey || nextKey === rowKey) break;
      rowKey = nextKey;
    }
    return { logs: out, truncated };
  }

  /** Letzter gemeldeter Wert vor "from", schrittweise weiter zurück. */
  async lastPowerBefore(id, from, spec) {
    const windows = [
      [from - 15 * 60000, from],
      [from - 3 * 3600000, from - 15 * 60000],
      [from - 24 * 3600000, from - 3 * 3600000],
    ];
    for (const [start, end] of windows) {
      const { logs } = await this.fetchLogs(id, start, end, 'cur_power', { maxPages: 3 });
      const powers = logs.filter((l) => l.code === 'cur_power' && l.event_time <= from);
      if (powers.length) {
        const last = powers.reduce((a, b) => (b.event_time > a.event_time ? b : a));
        return { t: last.event_time, w: scaled(spec, 'cur_power', last.value) };
      }
    }
    return null;
  }

  /**
   * Leistungsverlauf aus den Tuya-Protokollen: Meldungen des Geräts (cur_power, add_ele).
   * Das Gerät meldet bei Änderungen; zwischen zwei Meldungen gilt der letzte Wert. Der Zeitraum
   * wird in Stücke geteilt und parallel geladen, weil Alexa einem Skill nur Sekunden lässt.
   */
  async powerHistory(device, from, to, { deadline = Infinity } = {}) {
    const spec = await this.spec(device.nativeId);
    const count = Math.min(24, Math.max(1, Math.ceil((to - from) / (45 * 60000))));
    const size = (to - from) / count;
    const chunks = [];
    for (let i = 0; i < count; i += 1) chunks.push([from + i * size, i === count - 1 ? to : from + (i + 1) * size]);
    const [parts, before] = await Promise.all([
      mapLimit(chunks, 6, ([start, end]) => this.fetchLogs(device.nativeId, start, end, 'cur_power,add_ele', { deadline })),
      this.lastPowerBefore(device.nativeId, from, spec).catch(() => null),
    ]);
    const logs = parts.flatMap((p) => p.logs);
    const seen = new Set();
    const points = [];
    let energyRaw = 0;
    let hasEnergy = false;
    for (const log of logs) {
      const key = `${log.code}|${log.event_time}|${log.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (log.event_time < from || log.event_time > to) continue;
      if (log.code === 'cur_power') {
        const w = scaled(spec, 'cur_power', log.value);
        if (w !== null) points.push({ t: Number(log.event_time), w });
      } else if (log.code === 'add_ele') {
        const n = Number(log.value);
        if (Number.isFinite(n)) {
          energyRaw += n;
          hasEnergy = true;
        }
      }
    }
    points.sort((a, b) => a.t - b.t);
    const eleScale = scaleOf(spec, 'add_ele');
    return {
      points,
      before,
      deviceEnergyKwh: hasEnergy ? energyRaw / 10 ** (eleScale === null ? 3 : eleScale) : null,
      truncated: parts.some((p) => p.truncated),
      current: 'cur_power' in device.status ? scaled(spec, 'cur_power', device.status.cur_power) : null,
    };
  }
}

module.exports = {
  TuyaAdapter,
  buildTuyaCommands,
  daysFromLoops,
  describeTuyaState,
  deviceType,
  loopsFor,
  offsetString,
  _caches: CACHES,
};
