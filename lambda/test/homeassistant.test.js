'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { fakeFetch, silentLog, testConfig } = require('./helpers');
const { HttpClient } = require('../src/http');
const { ToolRegistry } = require('../src/tools');
const { SmartHome } = require('../src/smarthome');
const { buildHaCalls, _caches } = require('../src/smarthome/homeassistant');

const HA = 'http://homeassistant.local:8123';

/** Kleine Home-Assistant-Attrappe mit Geräten, Automationen und Echo-Geräten. */
function fakeHa({ version = '2025.11.2' } = {}) {
  const ha = { services: [], automations: {}, version };
  const rows = [
    ['light.stehlampe', 'Stehlampe', 'off', 'Wohnzimmer', '', '', null, null, null, null],
    ['light.decke_kueche', 'Deckenlicht Küche', 'on', 'Küche', '', '', 128, null, null, null],
    ['switch.kaffeemaschine', 'Kaffeemaschine', 'off', 'Küche', 'outlet', '', null, null, null, null],
    ['cover.garage', 'Garagentor', 'closed', 'Garage', 'garage', '', null, 0, null, null],
    ['climate.bad', 'Heizung Bad', 'heat', 'Bad', '', '', null, null, 20.5, 22],
    ['sensor.waschmaschine_leistung', 'Waschmaschine Leistung', '412.5', 'Bad', 'power', 'W', null, null, null, null],
    ['binary_sensor.fenster_bad', 'Fenster Bad', 'on', 'Bad', 'window', '', null, null, null, null],
  ];
  const echos = [
    ['dev-echo-1', 'Echo Küche', 'notify.echo_kueche_speak', 'Küche'],
    ['dev-echo-1', 'Echo Küche', 'switch.echo_kueche_do_not_disturb', 'Küche'],
    ['dev-echo-2', 'Echo Schlafzimmer', 'notify.echo_schlafzimmer_speak', 'Schlafzimmer'],
  ];
  const json = (body) => ({ body });
  ha.route = [
    (url) => url.startsWith(HA),
    (url, init) => {
      const u = new URL(url);
      const method = init.method || 'GET';
      if (init.headers.Authorization !== 'Bearer ha-token') return { status: 401, body: { message: 'Unauthorized' } };
      const body = init.body ? JSON.parse(init.body) : null;
      if (u.pathname === '/api/template') {
        return { body: JSON.stringify(body.template.includes("integration_entities('alexa_devices')") ? echos : rows) };
      }
      if (u.pathname === '/api/config') return json({ version: ha.version });
      let match;
      if ((match = /^\/api\/services\/([^/]+)\/([^/]+)$/.exec(u.pathname)) && method === 'POST') {
        ha.services.push({ service: `${match[1]}.${match[2]}`, data: body });
        return json([]);
      }
      if ((match = /^\/api\/config\/automation\/config\/([^/]+)$/.exec(u.pathname))) {
        if (method === 'POST') {
          ha.automations[match[1]] = body;
          return json({ result: 'ok' });
        }
        if (method === 'DELETE') {
          delete ha.automations[match[1]];
          return json({ result: 'ok' });
        }
        return ha.automations[match[1]] ? json(ha.automations[match[1]]) : { status: 404, body: { message: 'Resource not found' } };
      }
      if (u.pathname === '/api/states') {
        return json(
          Object.entries(ha.automations).map(([id, cfg]) => ({
            entity_id: `automation.${id}`,
            state: 'on',
            attributes: { id, friendly_name: cfg.alias },
          })),
        );
      }
      return { status: 404, body: { message: `unbekannt: ${method} ${u.pathname}` } };
    },
  ];
  return ha;
}

function setup(options = {}) {
  _caches.clear();
  const ha = fakeHa(options);
  const config = testConfig({ homeAssistantUrl: HA, homeAssistantToken: 'ha-token', alexaDevice: options.alexaDevice || '' });
  const http = new HttpClient({ fetchImpl: fakeFetch([ha.route]) });
  const smartHome = new SmartHome({ config, http, log: silentLog });
  const registry = new ToolRegistry(config);
  const ctx = {
    config,
    timeZone: 'Europe/Berlin',
    now: new Date('2026-12-07T17:00:00Z'),
    deadline: Date.now() + 30000,
    flags: { permissionScopes: new Set() },
    log: silentLog,
    smartHome,
    profile: { facts: [] },
    markProfileChanged() {},
    canAskForPermission: () => false,
  };
  const run = async (name, input) => {
    const { result } = await registry.execute({ id: 'toolu_1', name, input }, ctx);
    return { error: result.is_error ? result.content : null, data: result.is_error ? null : JSON.parse(result.content) };
  };
  return { ha, run };
}

test('Home Assistant: Geräte mit Räumen, Zuständen und Sensoren', async () => {
  const { run } = setup();
  const result = await run('geraete_abrufen', {});
  const byName = Object.fromEntries(result.data.geraete.map((d) => [d.name, d]));
  assert.strictEqual(byName['Deckenlicht Küche'].zustand, 'an, 50 %');
  assert.strictEqual(byName.Kaffeemaschine.typ, 'steckdose');
  assert.strictEqual(byName['Heizung Bad'].zustand, 'heizt, 20,5 °C, Soll 22 °C');
  assert.strictEqual(byName['Waschmaschine Leistung'].zustand, '412,5 W');
  assert.strictEqual(byName['Fenster Bad'].zustand, 'offen');
});

test('Home Assistant: Dienstaufrufe für Licht, Heizung und Rollladen', () => {
  const light = { nativeId: 'light.stehlampe', domain: 'light', name: 'Stehlampe' };
  assert.deepStrictEqual(buildHaCalls(light, { action: 'an', brightness: 40, kelvin: 2700, transitionSec: 600 }), [
    { service: 'light.turn_on', data: { entity_id: 'light.stehlampe', brightness_pct: 40, color_temp_kelvin: 2700, transition: 600 } },
  ]);
  assert.deepStrictEqual(buildHaCalls({ nativeId: 'climate.bad', domain: 'climate', name: 'Heizung' }, { action: 'einstellen', temperature: 21.5 }), [
    { service: 'climate.set_temperature', data: { entity_id: 'climate.bad', temperature: 21.5 } },
  ]);
  assert.deepStrictEqual(buildHaCalls({ nativeId: 'cover.rollo', domain: 'cover', name: 'Rollo' }, { action: 'einstellen', position: 30 }), [
    { service: 'cover.set_cover_position', data: { entity_id: 'cover.rollo', position: 30 } },
  ]);
  assert.throws(() => buildHaCalls({ nativeId: 'sensor.x', domain: 'sensor', name: 'Sensor' }, { action: 'an' }), /Sensor/);
});

test('Home Assistant: Schalten, aber kein Garagentor per Sprache öffnen', async () => {
  const { run, ha } = setup();
  const result = await run('geraete_steuern', { ziele: ['Kaffeemaschine'], aktion: 'an' });
  assert.strictEqual(result.data.geschaltet.length, 1);
  assert.deepStrictEqual(ha.services, [{ service: 'switch.turn_on', data: { entity_id: 'switch.kaffeemaschine' } }]);
  const garage = await run('geraete_steuern', { ziele: ['Garagentor'], aktion: 'oeffnen' });
  assert.match(garage.data.fehler[0].fehler, /Sicherheitsgründen/);
  assert.strictEqual(ha.services.length, 1);
});

test('Home Assistant: Zeitplan wird eine Automation im neuen oder alten Format', async () => {
  const modern = setup();
  const created = await modern.run('zeitplan_erstellen', { ziele: ['Stehlampe'], aktion: 'an', helligkeit: 60, wiederholung: { rhythmus: 'werktags', uhrzeit: '06:45' } });
  const id = created.data.angelegt[0].id.replace(/^ha:/, '');
  assert.match(id, /^claude_/);
  const automation = modern.ha.automations[id];
  assert.deepStrictEqual(automation.triggers, [{ trigger: 'time', at: '06:45:00' }]);
  assert.deepStrictEqual(automation.conditions, [{ condition: 'time', weekday: ['mon', 'tue', 'wed', 'thu', 'fri'] }]);
  assert.deepStrictEqual(automation.actions, [{ action: 'light.turn_on', target: { entity_id: 'light.stehlampe' }, data: { brightness_pct: 60 } }]);
  assert.match(automation.alias, /^Claude: /);

  const list = await modern.run('zeitplaene_abrufen', { suche: 'Stehlampe' });
  assert.deepStrictEqual(list.data.zeitplaene.map((z) => z.wann), ['werktags um 06:45 Uhr']);
  await modern.run('zeitplan_aendern', { id: `ha:${id}`, aktion: 'pausieren' });
  assert.deepStrictEqual(modern.ha.services.pop(), { service: 'automation.turn_off', data: { entity_id: `automation.${id}` } });
  await modern.run('zeitplan_aendern', { id: `ha:${id}`, aktion: 'loeschen' });
  assert.deepStrictEqual(modern.ha.automations, {});

  const legacy = setup({ version: '2024.6.4' });
  const old = await legacy.run('zeitplan_erstellen', { ziele: ['Kaffeemaschine'], aktion: 'aus', wiederholung: { rhythmus: 'taeglich', uhrzeit: '22:00' } });
  const oldAutomation = legacy.ha.automations[old.data.angelegt[0].id.replace(/^ha:/, '')];
  assert.deepStrictEqual(oldAutomation.trigger, [{ platform: 'time', at: '22:00:00' }]);
  assert.deepStrictEqual(oldAutomation.action, [{ service: 'switch.turn_off', target: { entity_id: 'switch.kaffeemaschine' } }]);
  assert.deepStrictEqual(oldAutomation.condition, []);
});

test('Alexa-Befehl geht über Home Assistant an das gewünschte Echo', async () => {
  const { run, ha } = setup({ alexaDevice: 'Küche' });
  const result = await run('alexa_befehl', { befehl: 'Alexa, stell einen Wecker für 6:30 Uhr' });
  assert.deepStrictEqual([result.data.gesendet, result.data.echo], ['stell einen Wecker für 6:30 Uhr', 'Echo Küche']);
  assert.deepStrictEqual(ha.services.pop(), {
    service: 'alexa_devices.send_text_command',
    data: { device_id: 'dev-echo-1', text_command: 'stell einen Wecker für 6:30 Uhr' },
  });
  const bedroom = await run('alexa_befehl', { befehl: 'Spiel WDR 2', geraet: 'Schlafzimmer' });
  assert.strictEqual(bedroom.data.echo, 'Echo Schlafzimmer');
  const unknown = await run('alexa_befehl', { befehl: 'Spiel Musik', geraet: 'Dachboden' });
  assert.match(unknown.error, /Echo "Dachboden" nicht gefunden/);
});
