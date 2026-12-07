'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FakeClient, chatRequest, envelope, fakeFetch, silentLog, testConfig } = require('./helpers');
const { FakeTuya } = require('./fake-tuya');
const { MemoryStore } = require('../src/store');
const { createSkill } = require('../src/skill');
const { _tokenCache } = require('../src/smarthome/tuya-client');
const { _caches } = require('../src/smarthome/tuya');

const ALEXA = 'https://api.eu.amazonalexa.com';
const USER = 'amzn1.ask.account.TEST';
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

let counter = 0;

/** Skill mit Tuya-Attrappe, Gmail und Alexa-API. */
function makeSkill({ scripts = [{ text: ['Okay.'] }], logs = {} } = {}) {
  counter += 1;
  _tokenCache.clear();
  _caches.clear();
  const tuya = new FakeTuya({ clientId: `skill-${counter}`, logs });
  const mails = [];
  const reminders = [];
  const routes = [
    tuya.route(),
    [(url) => url.endsWith('/users/me/profile'), () => ({ body: { emailAddress: 'max@example.com' } })],
    [(url) => url === GMAIL_SEND, (url, init) => {
      mails.push(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString('utf8'));
      return { body: { id: 'm1' } };
    }],
    [(url) => url === `${ALEXA}/v1/alerts/reminders`, (url, init) => {
      reminders.push(JSON.parse(init.body));
      return { body: { alertToken: 'r1' } };
    }],
    [(url) => url.startsWith(`${ALEXA}/v2/devices/`), () => ({ body: 'Europe/Berlin' })],
    [(url) => url === `${ALEXA}/v1/directives`, () => ({ status: 204 })],
  ];
  const store = new MemoryStore();
  const client = new FakeClient(scripts);
  const skill = createSkill({
    config: testConfig({ userName: 'Max', tuyaAccessId: tuya.clientId, tuyaAccessSecret: tuya.secret, fillerAfterMs: 5000, speakAsYouGoAfterMs: 5000 }),
    client,
    store,
    fetch: fakeFetch(routes),
    log: silentLog,
  });
  return { skill, store, client, tuya, mails, reminders };
}

/** So schickt Alexa eine Skill-Nachricht: ohne Sitzung, mit Google-Token der Kontoverknüpfung. */
function skillMessage(jobId, { accessToken = 'google-token' } = {}) {
  const user = { userId: USER };
  if (accessToken) user.accessToken = accessToken;
  return {
    version: '1.0',
    context: { System: { application: { applicationId: 'amzn1.ask.skill.test' }, user, apiEndpoint: ALEXA, apiAccessToken: 'alexa-token' } },
    request: { type: 'Messaging.MessageReceived', requestId: 'amzn1.echo-api.request.msg', timestamp: new Date().toISOString(), message: { jobId } },
  };
}

function finishedJob(id, now = Date.now()) {
  return { id, typ: 'strom', geraet: 'tuya:plug1', name: 'Waschmaschine', von: now - 63 * 60000, bis: now - 3 * 60000, intervall: 60, an: null, status: 'geplant', erstellt: now - 64 * 60000, versand: 'automatisch' };
}

function powerLogs(from) {
  return [
    { code: 'cur_power', value: '500', event_time: from - 60000 },
    { code: 'cur_power', value: '0', event_time: from + 30 * 60000 },
  ];
}

test('Skill-Nachricht vom Helfer: fertige Messung geht per Mail raus und wird als erledigt gemerkt', async () => {
  const job = finishedJob('auftrag1');
  const { skill, store, mails } = makeSkill({ logs: { plug1: powerLogs(job.von) } });
  await store.put(USER, { profile: { facts: ['Mag Kaffee'], jobs: [job] }, convo: { updatedAt: 0, history: [] } });
  const response = await skill.invoke(skillMessage('auftrag1'));
  assert.strictEqual(response.response.outputSpeech, undefined);
  assert.strictEqual(mails.length, 1);
  assert.match(mails[0], /Subject: Strommessung Waschmaschine/);
  assert.match(mails[0], /filename="Strom_Waschmaschine_\d{8}_\d{4}\.csv"/);
  const saved = await store.get(USER);
  assert.deepStrictEqual([saved.profile.jobs[0].status, saved.profile.jobs[0].an], ['gesendet', 'max@example.com']);
  assert.deepStrictEqual(saved.profile.facts, ['Mag Kaffee']);

  // Ein zweites Wecken (z. B. eine Wiederholung) verschickt nichts doppelt.
  await skill.invoke(skillMessage('auftrag1'));
  assert.strictEqual(mails.length, 1);
});

test('Skill-Nachricht ohne Google-Verknüpfung: Fehler wird gemerkt und Alexa erinnert daran', async () => {
  const job = finishedJob('auftrag2');
  const { skill, store, mails, reminders } = makeSkill({ logs: { plug1: powerLogs(job.von) } });
  await store.put(USER, { profile: { facts: [], jobs: [job] }, convo: {} });
  await skill.invoke(skillMessage('auftrag2', { accessToken: null }));
  assert.strictEqual(mails.length, 0);
  const saved = await store.get(USER);
  assert.deepStrictEqual([saved.profile.jobs[0].status, saved.profile.jobs[0].fehler], ['fehler', 'Google-Konto nicht verknüpft']);
  assert.strictEqual(reminders.length, 1);
  assert.match(reminders[0].alertInfo.spokenInfo.content[0].text, /Strommessung für Waschmaschine konnte ich nicht verschicken/);
});

test('Zu früh geweckt: Die laufende Messung bleibt unangetastet', async () => {
  const job = Object.assign(finishedJob('auftrag3'), { bis: Date.now() + 3600000 });
  const { skill, store, mails } = makeSkill();
  await store.put(USER, { profile: { facts: [], jobs: [job] }, convo: {} });
  await skill.invoke(skillMessage('auftrag3'));
  assert.strictEqual(mails.length, 0);
  assert.strictEqual((await store.get(USER)).profile.jobs[0].status, 'geplant');
});

test('Mit Smart Home kennt Claude die Regeln, die Werkzeuge und offene Aufträge', async () => {
  const job = Object.assign(finishedJob('auftrag4'), { versand: 'erinnerung' });
  const { skill, store, client } = makeSkill({ scripts: [{ text: ['Die Datei ist unterwegs.'] }] });
  await store.put(USER, { profile: { facts: [], jobs: [job] }, convo: {} });
  await skill.invoke(envelope(chatRequest('wie war die messung'), { userId: USER }));
  const params = client.calls[0].params;
  assert.match(params.system[0].text, /# Smart Home/);
  assert.match(params.system[0].text, /# Strom/);
  assert.doesNotMatch(params.system[0].text, /alexa_befehl/);
  assert.match(params.system[1].text, /Offene Aufträge:\n- auftrag4: Strommessung Waschmaschine, \d\d:\d\d bis \d\d:\d\d Uhr: fertig, aber noch nicht verschickt/);
  const names = params.tools.map((t) => t.name);
  for (const name of ['geraete_abrufen', 'geraete_steuern', 'zeitplan_erstellen', 'strom_auswerten', 'strom_messung_planen']) assert.ok(names.includes(name), name);
});
