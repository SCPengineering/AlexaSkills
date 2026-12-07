'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { fakeFetch, silentLog, testConfig } = require('./helpers');
const { FakeTuya } = require('./fake-tuya');
const { HttpClient } = require('../src/http');
const { GoogleApi } = require('../src/google-api');
const { AlexaApi } = require('../src/alexa-api');
const { ToolRegistry } = require('../src/tools');
const { SmartHome, planTiming, wakeLightPlan } = require('../src/smarthome');
const { TuyaClient, describeTuyaError, sign, _tokenCache } = require('../src/smarthome/tuya-client');
const { _caches } = require('../src/smarthome/tuya');
const { resolveTargets } = require('../src/smarthome/matching');
const { buildCommand } = require('../src/smarthome/commands');
const { buildReport, resample } = require('../src/smarthome/energy');
const { HelperClient, openJobLines, pruneJobs } = require('../src/jobs');

const NOW = Date.parse('2026-12-07T17:00:00Z'); // Montag, 18:00 Uhr in Berlin
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const HELPER_URL = 'https://helper.example/exec';
const REMINDERS = 'https://api.eu.amazonalexa.com/v1/alerts/reminders';

let counter = 0;

/** Frische Tuya-Attrappe, Registry und Werkzeugkontext. */
function setup({ fakeOptions = {}, config = {}, helper = false } = {}) {
  counter += 1;
  _tokenCache.clear();
  _caches.clear();
  const tuya = new FakeTuya(Object.assign({ clientId: `id-${counter}` }, fakeOptions));
  const calls = [];
  const mails = [];
  const routes = [
    tuya.route(),
    [(url) => url.endsWith('/users/me/profile'), () => ({ body: { emailAddress: 'max@example.com' } })],
    [(url) => url === GMAIL_SEND, (url, init) => {
      mails.push(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString('utf8'));
      return { body: { id: 'm1' } };
    }],
    [(url) => url === HELPER_URL, () => ({ body: { ok: true } })],
    [(url) => url === REMINDERS, () => ({ body: { alertToken: 'erinnerung-1' } })],
    [(url) => url.startsWith(`${REMINDERS}/`), () => ({ status: 204 })],
  ];
  const fullConfig = testConfig(
    Object.assign(
      { tuyaAccessId: tuya.clientId, tuyaAccessSecret: tuya.secret, electricityPrice: 0.3 },
      helper ? { helperUrl: HELPER_URL, helperSecret: 'ein-langes-geheimnis' } : {},
      config,
    ),
  );
  const http = new HttpClient({ fetchImpl: fakeFetch(routes, calls) });
  const smartHome = new SmartHome({ config: fullConfig, http, log: silentLog, now: () => NOW });
  const registry = new ToolRegistry(fullConfig);
  const profile = { facts: [] };
  const ctx = {
    config: fullConfig,
    timeZone: 'Europe/Berlin',
    now: new Date(NOW),
    locale: 'de-DE',
    deadline: Date.now() + 30000,
    flags: { endSession: false, linkAccount: false, permissionScopes: new Set() },
    log: silentLog,
    smartHome,
    helper: new HelperClient({ http, url: fullConfig.helperUrl, secret: fullConfig.helperSecret }),
    google: new GoogleApi({ http, accessToken: 'google-token' }),
    alexa: new AlexaApi({ http, apiAccessToken: 'alexa-token' }),
    userId: 'amzn1.ask.account.TEST',
    profile,
    hasPersistentStore: true,
    markProfileChanged() {},
    canAskForPermission: () => false,
    state: { turn: 1, drafts: {} },
    cache: {},
  };
  const run = async (name, input) => {
    const { result } = await registry.execute({ id: 'toolu_1', name, input }, ctx);
    return { error: result.is_error ? result.content : null, data: result.is_error ? null : JSON.parse(result.content) };
  };
  return { tuya, calls, mails, ctx, run, registry, smartHome };
}

test('Tuya-Signatur entspricht den Beispielen der Tuya-Doku', () => {
  const base = {
    clientId: '1KAD46OrT9HafiKdsXeg',
    secret: '4OHBOnWOqaEC1mWXOpVL3yV50s0qGSRC',
    t: '1588925778000',
    nonce: '5138cc3a9033d69856923fd07b491173',
    method: 'GET',
    signedHeaders: 'area_id:29a33e8796834b1efa6\ncall_id:8afdb70ab2ed11eb85290242ac130003\n',
  };
  assert.strictEqual(sign(Object.assign({}, base, { url: '/v1.0/token?grant_type=1' })), '9E48A3E93B302EEECC803C7241985D0A34EB944F40FB573C7B5C2A82158AF13E');
  assert.strictEqual(
    sign(Object.assign({}, base, { accessToken: '3f4eda2bdec17232f67c0b188af3eec1', url: '/v2.0/apps/schema/users?page_no=1&page_size=50' })),
    'AE4481C692AA80B25F3A7E12C3A5FD9BBF6251539DD78E565A1A72A508A88784',
  );
});

test('Tuya-Client merkt sich das Token und erneuert es bei "token invalid"', async () => {
  const { tuya } = setup();
  const http = new HttpClient({ fetchImpl: fakeFetch([tuya.route()]) });
  const client = new TuyaClient({ http, clientId: tuya.clientId, secret: tuya.secret, region: 'eu' });
  await client.request('GET', '/v1.0/iot-03/devices/status', { query: { device_ids: 'lamp1,lamp2' } });
  const status = await client.request('GET', '/v1.0/iot-03/devices/status', { query: { device_ids: 'plug1' } });
  assert.strictEqual(tuya.tokenCalls, 1);
  assert.strictEqual(status[0].id, 'plug1');
  tuya.token = 'abgelaufen';
  await client.request('GET', '/v1.0/iot-03/devices/lamp1/specification');
  assert.strictEqual(tuya.tokenCalls, 2);
  assert.match(describeTuyaError(1106), /Rechenzentrum/);
  assert.match(describeTuyaError(28841002), /Testphase/);
  assert.match(describeTuyaError(28841105), /API-Dienst/);
});

test('Geräte: Räume, Zustände mit Einheiten, Szenen und Filter', async () => {
  const { run } = setup();
  const all = await run('geraete_abrufen', {});
  assert.strictEqual(all.data.anzahl, 8);
  const byName = Object.fromEntries(all.data.geraete.map((d) => [d.name, d]));
  assert.deepStrictEqual(byName.Stehlampe, { id: 'tuya:lamp1', name: 'Stehlampe', typ: 'licht', zustand: 'aus', raum: 'Wohnzimmer' });
  assert.strictEqual(byName.Waschmaschine.zustand, 'an, 123,4 W');
  assert.strictEqual(byName['Thermometer Bad'].zustand, '21,5 °C, 55 % Luftfeuchte');
  assert.strictEqual(byName.Gartenlicht.zustand, 'offline');
  assert.strictEqual(byName.Filmabend.typ, 'szene');

  const living = await run('geraete_abrufen', { suche: 'Wohnzimmer' });
  assert.deepStrictEqual(living.data.geraete.map((d) => d.name), ['Stehlampe', 'Deckenlampe']);
  const on = await run('geraete_abrufen', { nur_eingeschaltet: true });
  assert.deepStrictEqual(on.data.geraete.map((d) => d.name), ['Deckenlampe', 'Waschmaschine']);
});

test('Schalten: ganzer Raum, Helligkeit mit Weißton, Farbe und Szene', async () => {
  const { run, tuya } = setup();
  const off = await run('geraete_steuern', { ziele: ['Licht im Wohnzimmer'], aktion: 'aus' });
  assert.strictEqual(off.data.geschaltet.length, 2);
  assert.deepStrictEqual(tuya.commands, [
    { id: 'lamp1', commands: [{ code: 'switch_led', value: false }] },
    { id: 'lamp2', commands: [{ code: 'switch_led', value: false }] },
  ]);

  tuya.commands = [];
  await run('geraete_steuern', { ziele: ['Stehlampe'], helligkeit: 50, farbtemperatur: 'warm' });
  assert.deepStrictEqual(tuya.commands[0].commands, [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'white' },
    { code: 'temp_value_v2', value: 0 },
    { code: 'bright_value_v2', value: 505 },
  ]);

  tuya.commands = [];
  const blue = await run('geraete_steuern', { ziele: ['stehlampe'], farbe: 'blau' });
  assert.strictEqual(blue.data.geschaltet[0].aktion, 'an, Farbe blau');
  const colour = tuya.commands[0].commands.find((c) => c.code === 'colour_data_v2');
  assert.deepStrictEqual(colour.value, { h: 235, s: 1000, v: 1000 });

  const scene = await run('geraete_steuern', { ziele: ['Filmabend'], aktion: 'starten' });
  assert.strictEqual(scene.data.geschaltet[0].aktion, 'gestartet');
  assert.deepStrictEqual(tuya.triggered, ['sc1']);
});

test('Schalten: mehrdeutig, verhört und offline werden gemeldet statt geraten', async () => {
  const { run, tuya } = setup();
  const ambiguous = await run('geraete_steuern', { ziele: ['Lampe'], aktion: 'an' });
  assert.deepStrictEqual(ambiguous.data.geschaltet, []);
  assert.ok(ambiguous.data.mehrdeutig[0].kandidaten.includes('Stehlampe (Wohnzimmer)'));
  assert.match(ambiguous.data.hinweis, /Nachfragen/);

  const misheard = await run('geraete_steuern', { ziele: ['Waschmaschiene'], aktion: 'aus' });
  assert.deepStrictEqual(misheard.data.nicht_gefunden, [{ suche: 'Waschmaschiene', vorschlaege: ['Waschmaschine (Bad)'] }]);

  const offline = await run('geraete_steuern', { ziele: ['Gartenlicht'], aktion: 'an' });
  assert.deepStrictEqual(offline.data.fehler, [{ geraet: 'Gartenlicht', fehler: 'Gartenlicht ist offline' }]);
  assert.strictEqual(tuya.commands.length, 0);

  const sensor = await run('geraete_steuern', { ziele: ['Thermometer Bad'], aktion: 'an' });
  assert.strictEqual(sensor.data.geschaltet.length, 0);
  assert.ok(sensor.data.fehler[0].fehler.length > 5);
});

test('Zeitplan werktags landet als Timer auf dem Gerät und lässt sich pausieren und löschen', async () => {
  const { run, tuya } = setup();
  const created = await run('zeitplan_erstellen', { ziele: ['Stehlampe'], aktion: 'an', wiederholung: { rhythmus: 'werktags', uhrzeit: '6:30' } });
  assert.deepStrictEqual(created.data.angelegt, [{ geraet: 'Stehlampe (Wohnzimmer)', aktion: 'an', wann: 'werktags um 06:30 Uhr', id: 'tuya:lamp1:claude:g1' }]);
  const body = tuya.timers.lamp1[0].body;
  assert.strictEqual(body.category, 'claude');
  assert.strictEqual(body.loops, '0111110'); // Sonntag zuerst
  assert.strictEqual(body.time_zone, '+01:00');
  assert.strictEqual(body.timezone_id, 'Europe/Berlin');
  assert.deepStrictEqual(body.instruct, [{ time: '06:30', functions: [{ code: 'switch_led', value: true }] }]);

  await run('zeitplan_erstellen', { ziele: ['Stehlampe'], aktion: 'aus', wiederholung: { rhythmus: 'taeglich', uhrzeit: '22:00' } });
  const list = await run('zeitplaene_abrufen', { suche: 'Stehlampe' });
  assert.deepStrictEqual(list.data.zeitplaene.map((z) => [z.wann, z.aktion, z.aktiv]), [
    ['werktags um 06:30 Uhr', 'an', true],
    ['täglich um 22:00 Uhr', 'aus', true],
  ]);

  await run('zeitplan_aendern', { id: 'tuya:lamp1:claude:g1', aktion: 'pausieren' });
  assert.strictEqual(tuya.timers.lamp1[0].status, 0);
  await run('zeitplan_aendern', { id: 'tuya:lamp1:claude:g1', aktion: 'loeschen' });
  const after = await run('zeitplaene_abrufen', { suche: 'Stehlampe' });
  assert.deepStrictEqual(after.data.zeitplaene.map((z) => z.wann), ['täglich um 22:00 Uhr']);

  const unknown = await run('zeitplan_aendern', { id: 'irgendwas', aktion: 'loeschen' });
  assert.match(unknown.error, /zeitplaene_abrufen/);
});

test('"In 30 Minuten aus" nutzt den Countdown des Geräts, einmalige Zeitpunkte ein Datum', async () => {
  const { run, tuya } = setup();
  const countdown = await run('zeitplan_erstellen', { ziele: ['Waschmaschine'], aktion: 'aus', in_minuten: 30 });
  assert.strictEqual(countdown.data.angelegt[0].art, 'Countdown auf dem Gerät');
  assert.deepStrictEqual(tuya.commands, [{ id: 'plug1', commands: [{ code: 'countdown_1', value: 1800 }] }]);

  const once = await run('zeitplan_erstellen', { ziele: ['Kaffeemaschine'], aktion: 'an', zeitpunkt: '2026-12-08T06:45' });
  assert.strictEqual(once.data.angelegt[0].wann, 'einmalig am 8.12. um 06:45 Uhr');
  const body = tuya.timers.plug2[0].body;
  assert.strictEqual(body.loops, '0000000');
  assert.deepStrictEqual(body.instruct, [{ time: '06:45', date: '20261208', functions: [{ code: 'switch_1', value: true }] }]);

  const past = await run('zeitplan_erstellen', { ziele: ['Kaffeemaschine'], aktion: 'an', zeitpunkt: '2026-12-07T08:00' });
  assert.match(past.error, /Vergangenheit/);
  const toggle = await run('zeitplan_erstellen', { ziele: ['Kaffeemaschine'], aktion: 'umschalten', in_minuten: 5 });
  assert.match(toggle.error, /an oder aus/);
});

test('Lichtwecker: wird in Stufen warmweiß heller und erreicht zur Uhrzeit die Zielhelligkeit', async () => {
  const { run, tuya } = setup();
  const result = await run('zeitplan_erstellen', {
    ziele: ['Nachttischlampe'],
    aktion: 'an',
    helligkeit: 80,
    uebergang_minuten: 20,
    wiederholung: { rhythmus: 'werktags', uhrzeit: '06:30' },
  });
  assert.strictEqual(result.data.angelegt[0].wann, 'werktags: ab 06:10 Uhr heller, um 06:30 Uhr 80 %');
  const steps = tuya.timers.lamp3[0].body.instruct;
  assert.deepStrictEqual(steps.map((s) => s.time), ['06:10', '06:15', '06:20', '06:25', '06:30']);
  const levels = steps.map((s) => s.functions.find((f) => f.code === 'bright_value_v2').value);
  assert.ok(levels.every((v, i) => i === 0 || v > levels[i - 1]), String(levels));
  assert.strictEqual(levels[levels.length - 1], 802);
  assert.ok(steps[0].functions.some((f) => f.code === 'temp_value_v2' && f.value === 0));

  // Über Mitternacht: Start am Vortag, Wochentage rücken mit.
  const plan = wakeLightPlan({ time: '00:10', days: ['mo', 'di', 'mi', 'do', 'fr'], date: null }, { action: 'an', brightness: 100, transitionSec: 1200 });
  assert.strictEqual(plan.start, '23:50');
  assert.deepStrictEqual(plan.days, ['so', 'mo', 'di', 'mi', 'do']);
});

test('planTiming versteht Rhythmen, Zeitpunkte und Minuten', () => {
  const now = new Date(NOW);
  const timeZone = 'Europe/Berlin';
  assert.deepStrictEqual(planTiming({ wiederholung: { rhythmus: 'wochenende', uhrzeit: '9:00' } }, { now, timeZone }).days, ['sa', 'so']);
  const weekly = planTiming({ wiederholung: { rhythmus: 'woechentlich', tage: ['MO', 'DO'], uhrzeit: '07:15' } }, { now, timeZone });
  assert.deepStrictEqual([weekly.days, weekly.label], [['mo', 'do'], 'Mo, Do um 07:15 Uhr']);
  const inMinutes = planTiming({ in_minuten: 90 }, { now, timeZone });
  assert.deepStrictEqual([inMinutes.time, inMinutes.date, inMinutes.relativeSec], ['19:30', '2026-12-07', 5400]);
  assert.throws(() => planTiming({ wiederholung: { rhythmus: 'woechentlich', uhrzeit: '07:15' } }, { now, timeZone }), /tage/);
  assert.throws(() => planTiming({}, { now, timeZone }), /wiederholung, zeitpunkt oder in_minuten/);
});

test('Gerätenamen: Räume, Gruppen, Standardraum und Tippfehler', () => {
  const devices = [
    { id: '1', name: 'Stehlampe', room: 'Wohnzimmer', type: 'licht' },
    { id: '2', name: 'Deckenlampe', room: 'Wohnzimmer', type: 'licht' },
    { id: '3', name: 'Deckenlampe', room: 'Schlafzimmer', type: 'licht' },
    { id: '4', name: 'Lampe Fernseher', room: 'Wohnzimmer', type: 'steckdose' },
    { id: '5', name: 'Kaffeemaschine', room: 'Küche', type: 'steckdose' },
  ];
  const ids = (result) => (result.devices || []).map((d) => d.id);
  assert.deepStrictEqual(ids(resolveTargets(devices, 'Licht im Wohnzimmer')), ['1', '2', '4']);
  assert.deepStrictEqual(ids(resolveTargets(devices, 'alle Lichter')), ['1', '2', '3', '4']);
  assert.deepStrictEqual(ids(resolveTargets(devices, 'Deckenlampe im Schlafzimmer')), ['3']);
  assert.ok(resolveTargets(devices, 'Licht').ambiguous);
  assert.deepStrictEqual(ids(resolveTargets(devices, 'Licht', { defaultRoom: 'Schlafzimmer' })), ['3']);
  assert.deepStrictEqual(ids(resolveTargets(devices, 'Kaffeemaschine')), ['5']);
  assert.deepStrictEqual(resolveTargets(devices, 'Kafeemaschine').suggestions.map((d) => d.id), ['5']);
});

test('Befehle werden geprüft, bevor etwas geschaltet wird', () => {
  assert.throws(() => buildCommand({ aktion: 'aus', helligkeit: 30 }), /passen nicht/);
  assert.throws(() => buildCommand({}), /aktion fehlt/);
  assert.deepStrictEqual(buildCommand({ helligkeit: 140 }), { action: 'an', brightness: 100 });
  assert.deepStrictEqual(buildCommand({ temperatur: 21.3 }), { action: 'einstellen', temperature: 21.5 });
  assert.strictEqual(buildCommand({ farbe: '#ff0000' }).color.h, 0);
  assert.strictEqual(buildCommand({ farbe: 'warmweiß' }).kelvin, 2700);
});

/** Waschmaschine: 100 W in der ersten Stunde, danach aus. Viele Meldungen, mehrere Seiten. */
function washerLogs(from) {
  const logs = [{ code: 'cur_power', value: '1000', event_time: from - 10 * 60000 }];
  for (let i = 1; i < 60; i += 1) logs.push({ code: 'cur_power', value: '1000', event_time: from + i * 60000 });
  logs.push({ code: 'cur_power', value: '0', event_time: from + 60 * 60000 });
  logs.push({ code: 'add_ele', value: '100', event_time: from + 61 * 60000 });
  return logs;
}

test('Stromverbrauch der letzten zwei Stunden aus dem Geräteprotokoll', async () => {
  const from = NOW - 2 * 3600000;
  const { run, tuya } = setup({ fakeOptions: { logs: { plug1: washerLogs(from) } } });
  tuya.logPageSize = 20; // erzwingt mehrere Seiten
  const result = await run('strom_auswerten', { geraet: 'Waschmaschine', minuten: 120 });
  assert.strictEqual(result.error, null);
  assert.deepStrictEqual(
    {
      zeitraum: result.data.zeitraum,
      durchschnitt: result.data.durchschnitt_watt,
      spitze: result.data.spitze_watt,
      kwh: result.data.verbrauch_kwh,
      geraet_kwh: result.data.verbrauch_laut_geraet_kwh,
      kosten: result.data.kosten_euro,
      punkte: result.data.datenpunkte,
    },
    { zeitraum: '7.12. 16:00 bis 18:00 Uhr', durchschnitt: 50, spitze: 100, kwh: 0.1, geraet_kwh: 0.1, kosten: 0.03, punkte: 120 },
  );
  assert.ok(tuya.requests.filter((r) => r.path.endsWith('/logs')).length > 4);

  const noMeter = await run('strom_auswerten', { geraet: 'Kaffeemaschine', minuten: 60 });
  assert.match(noMeter.error, /Strom messen können: Waschmaschine/);
  const tooOld = await run('strom_auswerten', { geraet: 'Waschmaschine', von: '2026-11-20T10:00', bis: '2026-11-20T12:00' });
  assert.match(tooOld.error, /Woche/);
});

test('Strom per Mail: CSV mit Minutenwerten im deutschen Excel-Format', async () => {
  const from = NOW - 2 * 3600000;
  const { run, mails } = setup({ fakeOptions: { logs: { plug1: washerLogs(from) } } });
  const result = await run('strom_auswerten', { geraet: 'Waschmaschine', von: '16:00', bis: '18:00', per_mail: true });
  assert.strictEqual(result.data.mail, 'CSV gesendet an max@example.com');
  assert.strictEqual(mails.length, 1);
  const mime = mails[0];
  assert.match(mime, /^To: max@example\.com/m);
  assert.match(mime, /Content-Type: multipart\/mixed/);
  assert.match(mime, /filename="Strom_Waschmaschine_20261207_1600\.csv"/);
  const csvBase64 = mime.split('Content-Transfer-Encoding: base64\r\n\r\n')[2].split('\r\n--')[0].replace(/\r\n/g, '');
  const csv = Buffer.from(csvBase64, 'base64').toString('utf8');
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.strictEqual(lines[0], 'Zeit;Leistung (W);Energie seit Beginn (Wh)');
  assert.strictEqual(lines.length, 121);
  assert.strictEqual(lines[1], '2026-12-07 16:00;100;1,67');
  assert.strictEqual(lines[60], '2026-12-07 16:59;100;100');
  assert.strictEqual(lines[61], '2026-12-07 17:00;0;100');
});

test('Zu viele Meldungen für Alexas Zeitlimit geben eine klare Meldung statt einer lückenhaften Datei', async () => {
  const from = NOW - 2 * 3600000;
  const { run, ctx, mails } = setup({ fakeOptions: { logs: { plug1: washerLogs(from) } } });
  ctx.deadline = Date.now() + 900; // kaum Zeit übrig
  const result = await run('strom_auswerten', { geraet: 'Waschmaschine', minuten: 120, per_mail: true });
  assert.match(result.error, /kürzeren Zeitraum/);
  assert.strictEqual(mails.length, 0);
});

test('Strommessung planen: mit Helfer automatisch, ohne Helfer per Erinnerung, abbrechen', async () => {
  const { run, ctx, calls } = setup({ helper: true });
  const planned = await run('strom_messung_planen', { geraet: 'Waschmaschine', dauer_minuten: 180 });
  assert.strictEqual(planned.data.versand, 'automatisch per Mail, ein paar Minuten nach dem Ende');
  const job = ctx.profile.jobs[0];
  assert.deepStrictEqual(
    { geraet: job.geraet, von: job.von, bis: job.bis, intervall: job.intervall, status: job.status, versand: job.versand },
    { geraet: 'tuya:plug1', von: NOW, bis: NOW + 3 * 3600000, intervall: 60, status: 'geplant', versand: 'automatisch' },
  );
  const helperCall = JSON.parse(calls.find((c) => c.url === HELPER_URL).init.body);
  assert.deepStrictEqual(helperCall, {
    secret: 'ein-langes-geheimnis',
    action: 'schedule',
    job: { id: job.id, at: job.bis + 120000, userId: 'amzn1.ask.account.TEST', data: { jobId: job.id } },
  });
  assert.deepStrictEqual(openJobLines(ctx.profile, 'Europe/Berlin', NOW), [`- ${job.id}: Strommessung Waschmaschine, 18:00 bis 21:00 Uhr: läuft noch, Versand automatisch per Mail`]);

  const cancelled = await run('auftrag_abbrechen', { id: job.id });
  assert.strictEqual(cancelled.data.abgebrochen, job.id);
  assert.strictEqual(JSON.parse(calls.filter((c) => c.url === HELPER_URL)[1].init.body).action, 'cancel');
  assert.deepStrictEqual(openJobLines(ctx.profile, 'Europe/Berlin', NOW), []);

  // Ohne Helfer: Erinnerung zum Ende, Claude verschickt beim nächsten Gespräch.
  const plain = setup();
  const second = await plain.run('strom_messung_planen', { geraet: 'Waschmaschine', bis: '20:30' });
  assert.match(second.data.versand, /Erinnerung|erinnert/);
  const reminder = JSON.parse(plain.calls.find((c) => c.url === REMINDERS).init.body);
  assert.strictEqual(reminder.trigger.scheduledTime, '2026-12-07T20:32:00.000');
  assert.match(reminder.alertInfo.spokenInfo.content[0].text, /frag Claude nach der Messung/);
  const stored = plain.ctx.profile.jobs[0];
  assert.deepStrictEqual([stored.versand, stored.erinnerung], ['erinnerung', 'erinnerung-1']);
  assert.match(openJobLines(plain.ctx.profile, 'Europe/Berlin', NOW + 3 * 3600000)[0], /fertig, aber noch nicht verschickt/);
});

test('Fertige Messung wird im Gespräch verschickt und danach als erledigt gemerkt', async () => {
  const from = NOW - 2 * 3600000;
  const { run, ctx, mails } = setup({ fakeOptions: { logs: { plug1: washerLogs(from) } } });
  ctx.profile.jobs = [{ id: 'a1b2c3', typ: 'strom', geraet: 'tuya:plug1', name: 'Waschmaschine', von: from, bis: NOW - 60000, intervall: 60, an: null, status: 'geplant', erstellt: Date.now(), versand: 'erinnerung' }];
  const result = await run('strom_auswerten', { auftrag: 'a1b2c3' });
  assert.strictEqual(result.data.auftrag, 'erledigt');
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(ctx.profile.jobs[0].status, 'gesendet');
  const again = await run('strom_auswerten', { auftrag: 'a1b2c3' });
  assert.strictEqual(again.data.auftrag, 'schon erledigt');
  assert.strictEqual(mails.length, 1);

  ctx.profile.jobs.push({ id: 'laeuft', status: 'geplant', von: NOW, bis: NOW + 3600000, name: 'Waschmaschine' });
  const running = await run('strom_auswerten', { auftrag: 'laeuft' });
  assert.match(running.error, /läuft noch/);
});

test('Aufträge: Erledigte verschwinden nach einer Woche, höchstens 20 bleiben', () => {
  const now = Date.now();
  const profile = {
    jobs: [
      { id: 'alt', status: 'gesendet', erledigt: now - 8 * 24 * 3600000 },
      { id: 'neu', status: 'gesendet', erledigt: now - 3600000 },
      { id: 'offen', status: 'geplant', erstellt: now - 30 * 24 * 3600000 },
    ],
  };
  assert.deepStrictEqual(pruneJobs(profile, now).map((j) => j.id), ['neu', 'offen']);
});

test('Treppenfunktion: Minutenmittel gewichten Meldungen nach ihrer Dauer', () => {
  const from = Date.parse('2026-12-07T10:00:00Z');
  const points = [
    { t: from + 30000, w: 200 },
    { t: from + 90000, w: 0 },
  ];
  const rows = resample({ points, before: { t: from - 1000, w: 100 }, from, to: from + 180000, intervalSec: 60 });
  assert.deepStrictEqual(rows.map((r) => r.avg), [150, 100, 0]);
  // Ohne Wert vor dem Beginn bleiben die ersten Minuten leer.
  const late = [{ t: from + 90000, w: 50 }];
  const report = buildReport({ deviceName: 'Föhn', history: { points: late, before: null, deviceEnergyKwh: null }, from, to: from + 180000, intervalSec: 60, timeZone: 'Europe/Berlin' });
  assert.strictEqual(report.summary.hinweis, 'Am Anfang des Zeitraums fehlen Messwerte; die Datei lässt diese Minuten leer.');
  assert.strictEqual(report.summary.durchschnitt_watt, 50);
  assert.strictEqual(report.filename, 'Strom_Foehn_20261207_1100.csv');
  assert.match(report.csv, /2026-12-07 11:00;;0\r\n2026-12-07 11:01;50;0,42\r\n/);
});

test('Smart-Home-Werkzeuge erscheinen nur, wenn eine Anbindung eingerichtet ist', () => {
  const names = (config) => new ToolRegistry(testConfig(config)).tools.map((t) => t.name);
  assert.ok(!names({}).includes('geraete_steuern'));
  const tuyaOnly = names({ tuyaAccessId: 'a', tuyaAccessSecret: 'b' });
  assert.ok(tuyaOnly.includes('geraete_steuern') && tuyaOnly.includes('strom_messung_planen'));
  assert.ok(!tuyaOnly.includes('alexa_befehl'));
  assert.ok(names({ homeAssistantUrl: 'http://ha.local:8123', homeAssistantToken: 't' }).includes('alexa_befehl'));
});
