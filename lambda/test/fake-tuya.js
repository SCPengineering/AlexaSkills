'use strict';

const crypto = require('crypto');

// Kleine Tuya Cloud zum Testen. Sie prüft jede Signatur unabhängig vom Skill-Code nach dem
// Verfahren aus der Tuya-Doku, kennt Geräte, Räume, Szenen, Timer und Geräteprotokolle und
// merkt sich alle Befehle.

const BASE = 'https://openapi.tuyaeu.com';

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function spec(functions, status = []) {
  const entry = ([code, type, values]) => ({ code, type, values: JSON.stringify(values || {}) });
  return { category: '', functions: functions.map(entry), status: functions.concat(status).map(entry) };
}

const LIGHT_SPEC = spec([
  ['switch_led', 'Boolean'],
  ['work_mode', 'Enum', { range: ['white', 'colour', 'scene', 'music'] }],
  ['bright_value_v2', 'Integer', { min: 10, max: 1000, scale: 0, step: 1 }],
  ['temp_value_v2', 'Integer', { min: 0, max: 1000, scale: 0, step: 1 }],
  ['colour_data_v2', 'Json', { h: { min: 0, scale: 0, unit: '', max: 360, step: 1 }, s: { min: 0, scale: 0, unit: '', max: 1000, step: 1 }, v: { min: 0, scale: 0, unit: '', max: 1000, step: 1 } }],
  ['countdown_1', 'Integer', { min: 0, max: 86400, scale: 0, step: 1 }],
]);

const PLUG_SPEC = spec(
  [
    ['switch_1', 'Boolean'],
    ['countdown_1', 'Integer', { min: 0, max: 86400, scale: 0, step: 1 }],
  ],
  [
    ['cur_power', 'Integer', { unit: 'W', min: 0, max: 50000, scale: 1, step: 1 }],
    ['cur_voltage', 'Integer', { unit: 'V', min: 0, max: 5000, scale: 1, step: 1 }],
    ['cur_current', 'Integer', { unit: 'mA', min: 0, max: 30000, scale: 0, step: 1 }],
    ['add_ele', 'Integer', { unit: 'kwh', min: 0, max: 50000, scale: 3, step: 100 }],
  ],
);

const SENSOR_SPEC = spec([], [
  ['va_temperature', 'Integer', { unit: '℃', min: -200, max: 600, scale: 1, step: 1 }],
  ['va_humidity', 'Integer', { unit: '%', min: 0, max: 100, scale: 0, step: 1 }],
]);

function defaultDevices() {
  return [
    { id: 'lamp1', name: 'Stehlampe', category: 'dj', room: 'Wohnzimmer', spec: LIGHT_SPEC, status: { switch_led: false, work_mode: 'white', bright_value_v2: 500, temp_value_v2: 300, countdown_1: 0 } },
    { id: 'lamp2', name: 'Deckenlampe', category: 'dj', room: 'Wohnzimmer', spec: LIGHT_SPEC, status: { switch_led: true, work_mode: 'white', bright_value_v2: 1000, temp_value_v2: 500 } },
    { id: 'lamp3', name: 'Nachttischlampe', category: 'dj', room: 'Schlafzimmer', spec: LIGHT_SPEC, status: { switch_led: false, work_mode: 'white', bright_value_v2: 300 } },
    { id: 'plug1', name: 'Waschmaschine', category: 'cz', room: 'Bad', spec: PLUG_SPEC, status: { switch_1: true, countdown_1: 0, cur_power: 1234, cur_voltage: 2301, cur_current: 540, add_ele: 0 } },
    { id: 'plug2', name: 'Kaffeemaschine', category: 'cz', room: 'Küche', spec: spec([['switch_1', 'Boolean']]), status: { switch_1: false } },
    { id: 'th1', name: 'Thermometer Bad', category: 'wsdcg', room: 'Bad', spec: SENSOR_SPEC, status: { va_temperature: 215, va_humidity: 55 } },
    { id: 'off1', name: 'Gartenlicht', category: 'dj', room: '', spec: LIGHT_SPEC, status: { switch_led: false }, online: false },
  ];
}

class FakeTuya {
  constructor({ clientId = 'tuya-test-id', secret = 'tuya-test-secret', devices = defaultDevices(), scenes, logs = {} } = {}) {
    this.clientId = clientId;
    this.secret = secret;
    this.devices = devices;
    this.scenes = scenes || [{ scene_id: 'sc1', name: 'Filmabend', enabled: true }];
    this.logs = logs;
    this.commands = [];
    this.timers = {};
    this.triggered = [];
    this.requests = [];
    this.tokenCalls = 0;
    this.token = null;
    this.timerCounter = 0;
    this.logPageSize = 100;
    this.failures = [];
  }

  device(id) {
    return this.devices.find((d) => d.id === id);
  }

  /** Signatur nach Tuya-Doku: HMAC-SHA256(client_id + access_token + t + nonce + stringToSign). */
  checkSign(url, init) {
    const u = new URL(url);
    const params = Array.from(u.searchParams.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const signedUrl = params.length ? `${u.pathname}?${params.map(([k, v]) => `${k}=${v}`).join('&')}` : u.pathname;
    const h = init.headers || {};
    const stringToSign = [init.method || 'GET', sha256(init.body || ''), '', signedUrl].join('\n');
    const expected = crypto
      .createHmac('sha256', this.secret)
      .update(h.client_id + (h.access_token || '') + h.t + (h.nonce || '') + stringToSign, 'utf8')
      .digest('hex')
      .toUpperCase();
    return h.client_id === this.clientId && h.sign === expected && h.sign_method === 'HMAC-SHA256';
  }

  route() {
    return [(url) => url.startsWith(BASE), (url, init) => this.handle(url, init)];
  }

  handle(url, init) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const path = u.pathname;
    const query = Object.fromEntries(u.searchParams.entries());
    const body = init.body ? JSON.parse(init.body) : null;
    this.requests.push({ method, path, query, body });
    const ok = (result) => ({ body: { success: true, result, t: Date.now() } });
    const fail = (code, msg) => ({ body: { success: false, code, msg, t: Date.now() } });
    if (!this.checkSign(url, init)) return fail(1004, 'sign invalid');

    if (path === '/v1.0/token') {
      this.tokenCalls += 1;
      this.token = `token-${this.tokenCalls}`;
      return ok({ access_token: this.token, expire_time: 7200, refresh_token: 'r', uid: 'cloud-user' });
    }
    if (init.headers.access_token !== this.token) return fail(1010, 'token invalid');
    const failure = this.failures.find((f) => f.path.test(path) && (!f.method || f.method === method));
    if (failure) {
      if (failure.once) this.failures.splice(this.failures.indexOf(failure), 1);
      return fail(failure.code, failure.msg || 'Fehler');
    }

    let match;
    if (path === '/v1.0/iot-01/associated-users/devices') {
      return ok({
        devices: this.devices.map((d) => ({ id: d.id, name: d.name, category: d.category, online: d.online !== false, uid: 'home-user', product_name: 'Test' })),
        has_more: false,
        last_row_key: '',
        total: this.devices.length,
      });
    }
    if (path === '/v1.0/iot-03/devices/status') {
      const ids = String(query.device_ids || '').split(',');
      return ok(ids.map((id) => this.device(id)).filter(Boolean).map((d) => ({ id: d.id, status: Object.entries(d.status).map(([code, value]) => ({ code, value })) })));
    }
    if ((match = /^\/v1\.0\/iot-03\/devices\/([^/]+)\/specification$/.exec(path))) {
      const device = this.device(match[1]);
      return device ? ok(Object.assign({}, device.spec, { category: device.category })) : fail(2009, 'not found');
    }
    if ((match = /^\/v1\.0\/iot-03\/devices\/([^/]+)\/commands$/.exec(path)) && method === 'POST') {
      const device = this.device(match[1]);
      if (!device) return fail(2009, 'not found');
      if (device.online === false) return fail(2001, 'device is offline');
      this.commands.push({ id: device.id, commands: body.commands });
      for (const { code, value } of body.commands) device.status[code] = value;
      return ok(true);
    }
    if (path === '/v1.0/users/home-user/homes') return ok([{ home_id: 77, name: 'Zuhause' }]);
    if (path === '/v1.0/homes/77/rooms') {
      const names = Array.from(new Set(this.devices.map((d) => d.room).filter(Boolean)));
      return ok({ home_id: 77, rooms: names.map((name, i) => ({ room_id: 100 + i, name })) });
    }
    if ((match = /^\/v1\.0\/homes\/77\/rooms\/(\d+)\/devices$/.exec(path))) {
      const names = Array.from(new Set(this.devices.map((d) => d.room).filter(Boolean)));
      const name = names[Number(match[1]) - 100];
      return ok(this.devices.filter((d) => d.room === name).map((d) => ({ id: d.id, name: d.name })));
    }
    if (path === '/v1.0/homes/77/scenes') return ok(this.scenes);
    if ((match = /^\/v1\.0\/homes\/77\/scenes\/([^/]+)\/trigger$/.exec(path)) && method === 'POST') {
      this.triggered.push(match[1]);
      return ok(true);
    }
    if ((match = /^\/v1\.0\/devices\/([^/]+)\/timers$/.exec(path))) {
      const id = match[1];
      if (method === 'POST') {
        this.timerCounter += 1;
        const groupId = `g${this.timerCounter}`;
        (this.timers[id] = this.timers[id] || []).push({ groupId, category: body.category, status: 1, body });
        return ok(groupId);
      }
      const byCategory = {};
      for (const timer of this.timers[id] || []) {
        const block = (byCategory[timer.category] = byCategory[timer.category] || { category: { category: timer.category, status: 1 }, groups: [] });
        block.groups.push({
          id: timer.groupId,
          timers: timer.body.instruct.map((step) => ({
            alias_name: timer.body.alias_name || '',
            time: step.time,
            date: step.date || '',
            loops: timer.body.loops,
            functions: step.functions,
            status: timer.status,
          })),
        });
      }
      return ok(Object.values(byCategory));
    }
    if ((match = /^\/v1\.0\/devices\/([^/]+)\/timers\/categories\/([^/]+)\/groups\/([^/]+)(\/status)?$/.exec(path))) {
      const list = this.timers[match[1]] || [];
      const timer = list.find((t) => t.category === match[2] && t.groupId === match[3]);
      if (!timer) return fail(1109, 'param is illegal');
      if (method === 'DELETE') list.splice(list.indexOf(timer), 1);
      else if (match[4] && method === 'PUT') timer.status = Number(body.value);
      return ok(true);
    }
    if ((match = /^\/v1\.0\/devices\/([^/]+)\/logs$/.exec(path))) {
      const codes = String(query.codes || '').split(',');
      const from = Number(query.start_time);
      const to = Number(query.end_time);
      const all = (this.logs[match[1]] || [])
        .filter((log) => codes.includes(log.code) && log.event_time >= from && log.event_time <= to)
        .sort((a, b) => b.event_time - a.event_time);
      const offset = Number(query.start_row_key || 0);
      const size = Math.min(Number(query.size || 20), this.logPageSize);
      const page = all.slice(offset, offset + size);
      const hasNext = offset + size < all.length;
      return ok({ device_id: match[1], logs: page, has_next: hasNext, next_row_key: hasNext ? String(offset + size) : '' });
    }
    return fail(1108, `uri path invalid: ${method} ${path}`);
  }
}

module.exports = { BASE, FakeTuya, LIGHT_SPEC, PLUG_SPEC, defaultDevices };
