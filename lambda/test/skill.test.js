'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { APIError } = require('@anthropic-ai/sdk');
const { FakeClient, chatRequest, envelope, fakeFetch, intentRequest, silentLog, speechOf, testConfig } = require('./helpers');
const { MemoryStore } = require('../src/store');
const { createSkill } = require('../src/skill');
const { SCOPES } = require('../src/alexa-api');

const ALEXA = 'https://api.eu.amazonalexa.com';

function alexaRoutes(extra = []) {
  return extra.concat([
    [(url) => url.startsWith(`${ALEXA}/v2/devices/`) && url.endsWith('System.timeZone'), () => ({ body: 'Europe/Berlin' })],
    [(url) => url === `${ALEXA}/v1/directives`, () => ({ status: 204 })],
  ]);
}

function makeSkill({ scripts, config = {}, routes = [], store = new MemoryStore(), calls = [] } = {}) {
  const client = new FakeClient(scripts);
  const skill = createSkill({
    config: testConfig(Object.assign({ userName: 'Max', fillerAfterMs: 5000, speakAsYouGoAfterMs: 5000 }, config)),
    client,
    store,
    fetch: fakeFetch(alexaRoutes(routes), calls),
    log: silentLog,
  });
  return { skill, client, store, calls };
}

test('Frage per "Alexa, frag Claude …" bekommt eine Antwort und beendet die Sitzung', async () => {
  const { skill, client } = makeSkill({ scripts: [{ text: ['Heute ist Nikolaus.'] }] });
  const response = await skill.invoke(envelope(chatRequest('was ist heute für ein tag')));
  assert.strictEqual(speechOf(response), 'Heute ist Nikolaus.');
  assert.strictEqual(response.response.shouldEndSession, true);
  assert.strictEqual(response.response.card.type, 'Simple');
  assert.match(response.response.card.content, /Du: was ist heute für ein tag/);
  const sent = client.calls[0].params;
  assert.match(sent.messages[0].content[0].text, /^\[\w+, \d+\. \w+ \d{4}, \d{2}:\d{2} Uhr\] was ist heute für ein tag$/);
  assert.match(sent.system[1].text, /Name: Max/);
  assert.deepStrictEqual(sent.system[0].cache_control, { type: 'ephemeral' });
});

test('Rückfrage hält die Sitzung offen und wiederholt die Frage als Reprompt', async () => {
  const { skill } = makeSkill({ scripts: [{ text: ['Welchen Termin meinst du?'] }] });
  const response = await skill.invoke(envelope(chatRequest('verschieb den termin')));
  assert.strictEqual(response.response.shouldEndSession, false);
  assert.match(response.response.reprompt.outputSpeech.ssml, /Welchen Termin meinst du\?/);
});

test('"Alexa, öffne Claude" begrüßt und hält das Gespräch offen', async () => {
  const { skill } = makeSkill({ scripts: [{ text: ['Klar.'] }] });
  const launch = await skill.invoke(envelope({ type: 'LaunchRequest' }));
  assert.strictEqual(speechOf(launch), 'Hallo Max! Was kann ich für dich tun?');
  assert.strictEqual(launch.response.shouldEndSession, false);
  assert.strictEqual(launch.sessionAttributes.mode, 'launch');
  const next = await skill.invoke(envelope(chatRequest('erzähl was'), { session: launch.sessionAttributes, isNew: false }));
  assert.strictEqual(speechOf(next), 'Klar.');
  assert.strictEqual(next.response.shouldEndSession, false);
});

test('Gesprächsverlauf bleibt über Anfragen erhalten', async () => {
  const { skill, client } = makeSkill({ scripts: [{ text: ['Anna ist deine Schwester.'] }, { text: ['Sie wohnt in Köln.'] }] });
  await skill.invoke(envelope(chatRequest('wer ist anna')));
  await skill.invoke(envelope(chatRequest('und wo wohnt sie')));
  const messages = client.calls[1].params.messages;
  assert.strictEqual(messages.length, 3);
  assert.deepStrictEqual(messages[1], { role: 'assistant', content: [{ type: 'text', text: 'Anna ist deine Schwester.' }] });
});

test('Erinnerung ohne Freigabe: Alexa fragt per Stimme, danach geht es weiter', async () => {
  let granted = false;
  const reminderCalls = [];
  const routes = [
    [
      (url) => url === `${ALEXA}/v1/alerts/reminders`,
      (url, init) => {
        reminderCalls.push(JSON.parse(init.body));
        return granted ? { status: 201, body: { alertToken: 'r-1', status: 'ON' } } : { status: 401, body: { message: 'no permission' } };
      },
    ],
  ];
  const { skill, client } = makeSkill({
    routes,
    scripts: [
      { text: [], toolUses: [{ name: 'erinnerung_erstellen', input: { text: 'Aufstehen', wiederholung: { rhythmus: 'werktags', uhrzeit: '06:30' } } }] },
      { text: ['Erledigt: Ich wecke dich werktags um halb sieben.'] },
    ],
  });
  const first = await skill.invoke(envelope(chatRequest('weck mich werktags um halb sieben')));
  assert.strictEqual(first.response.outputSpeech, undefined);
  const directive = first.response.directives[0];
  assert.strictEqual(directive.type, 'Connections.SendRequest');
  assert.strictEqual(directive.name, 'AskFor');
  assert.strictEqual(directive.payload.permissionScopes[0].permissionScope, SCOPES.reminders);

  granted = true;
  const answer = await skill.invoke(
    envelope({ type: 'Connections.Response', name: 'AskFor', status: { code: '200', message: 'OK' }, token: '', payload: { status: 'ACCEPTED', permissionScopes: [{ permissionScope: SCOPES.reminders, consentLevel: 'ACCOUNT' }] } }),
  );
  assert.strictEqual(speechOf(answer), 'Erledigt: Ich wecke dich werktags um halb sieben.');
  assert.strictEqual(reminderCalls.length, 2);
  // Der zweite Aufruf setzt den ersten unverändert fort: gleicher Systemprompt, Denkblock erhalten.
  const [call1, call2] = client.calls.map((call) => call.params);
  assert.strictEqual(JSON.stringify(call1.system), JSON.stringify(call2.system));
  assert.strictEqual(JSON.stringify(call1.tools), JSON.stringify(call2.tools));
  assert.strictEqual(call2.messages[1].content[0].type, 'thinking');
  assert.match(call2.messages[2].content[0].content, /"erstellt":true/);
});

test('abgelehnte Freigabe wird Claude als Fehler gemeldet', async () => {
  const routes = [[(url) => url === `${ALEXA}/v1/alerts/reminders`, () => ({ status: 401, body: {} })]];
  const { skill, client } = makeSkill({
    routes,
    scripts: [{ toolUses: [{ name: 'erinnerung_erstellen', input: { text: 'Tee', in_minuten: 5 } }] }, { text: ['Ohne Freigabe geht das leider nicht.'] }],
  });
  await skill.invoke(envelope(chatRequest('erinner mich in fünf minuten an den tee')));
  const answer = await skill.invoke(envelope({ type: 'Connections.Response', name: 'AskFor', status: { code: '200' }, token: '', payload: { status: 'DENIED' } }));
  assert.strictEqual(speechOf(answer), 'Ohne Freigabe geht das leider nicht.');
  const toolResult = client.calls[1].params.messages[2].content[0];
  assert.strictEqual(toolResult.is_error, true);
  assert.match(toolResult.content, /nicht erteilt/);
});

test('Zeitablauf bietet Weitermachen an, "ja" setzt fort', async () => {
  const { skill, client } = makeSkill({
    config: { responseBudgetMs: 400, minClaudeCallMs: 50 },
    scripts: [{ text: ['Kapitel eins beginnt. ', 'Es war einmal'], delayMs: 250 }, { text: [' ein König.'] }],
  });
  const first = await skill.invoke(envelope(chatRequest('erzähl mir eine lange geschichte')));
  assert.strictEqual(speechOf(first), 'Kapitel eins beginnt. Soll ich weitermachen?');
  assert.strictEqual(first.response.shouldEndSession, false);
  const second = await skill.invoke(envelope(intentRequest('AMAZON.YesIntent'), { session: first.sessionAttributes, isNew: false }));
  assert.strictEqual(speechOf(second), 'ein König.');
  const messages = client.calls[1].params.messages;
  assert.deepStrictEqual(messages[1], { role: 'assistant', content: [{ type: 'text', text: 'Kapitel eins beginnt.' }] });
  assert.match(messages[2].content[0].text, /Mach genau da weiter/);
});

test('"ja" ohne offene Fortsetzung geht als Antwort an Claude', async () => {
  const { skill, client } = makeSkill({ scripts: [{ text: ['Soll ich die Mail senden?'] }, { text: ['Gesendet.'] }] });
  const first = await skill.invoke(envelope(chatRequest('schreib anna dass ich später komme')));
  const second = await skill.invoke(envelope(intentRequest('AMAZON.YesIntent'), { session: first.sessionAttributes, isNew: false }));
  assert.strictEqual(speechOf(second), 'Gesendet.');
  assert.match(client.calls[1].params.messages[2].content[0].text, /\] Ja\.$/);
});

test('Morgen-Briefing ruft Daten vorab ab und zeigt ohne Google-Konto die Verknüpfungskarte', async () => {
  const routes = [
    [
      (url) => url.startsWith('https://api.open-meteo.com/v1/forecast'),
      () => ({
        body: {
          current: { time: '2026-12-07T07:00', temperature_2m: 2.4, apparent_temperature: -1, weather_code: 3, wind_speed_10m: 12, precipitation: 0, relative_humidity_2m: 80 },
          hourly: { time: ['2026-12-07T09:00'], temperature_2m: [3], precipitation_probability: [10], weather_code: [3] },
          daily: { time: ['2026-12-07'], weather_code: [61], temperature_2m_max: [5], temperature_2m_min: [1], precipitation_probability_max: [70], precipitation_sum: [2.1], sunrise: ['2026-12-07T08:20'], sunset: ['2026-12-07T16:30'], wind_speed_10m_max: [20] },
        },
      }),
    ],
  ];
  const { skill, client } = makeSkill({
    config: { homeLat: 50.94, homeLon: 6.96, homeCity: 'Köln' },
    routes,
    scripts: [{ text: ['Guten Morgen Max! Heute wird es grau bei bis zu fünf Grad, später Regen. Für Kalender und Mails musst du noch dein Google-Konto verknüpfen. Willst du mehr wissen?'] }],
  });
  const response = await skill.invoke(envelope(intentRequest('BriefingIntent')));
  assert.match(speechOf(response), /^Guten Morgen Max!/);
  assert.strictEqual(response.response.card.type, 'LinkAccount');
  const text = client.calls[0].params.messages[0].content[0].text;
  assert.match(text, /Gib mir mein Briefing für heute\./);
  assert.match(text, /<wetter>\n\{"ort":"Köln"/);
  assert.match(text, /<termine_heute>\nnicht verfügbar: .*Google/);
  assert.strictEqual(client.calls.length, 1);
});

test('Zwischenansagen gehen an die Progressive-Response-API', async () => {
  const calls = [];
  const { skill } = makeSkill({ calls, config: { fillerAfterMs: 20 }, scripts: [{ firstDelayMs: 150, text: ['Fertig.'] }] });
  const response = await skill.invoke(envelope(chatRequest('denk mal nach')));
  assert.strictEqual(speechOf(response), 'Fertig.');
  const progressive = calls.filter((call) => call.url === `${ALEXA}/v1/directives`);
  assert.strictEqual(progressive.length, 1);
  const body = JSON.parse(progressive[0].init.body);
  assert.strictEqual(body.directive.type, 'VoicePlayer.Speak');
  assert.match(body.header.requestId, /^amzn1\.echo-api\.request\./);
  assert.strictEqual(progressive[0].init.headers.Authorization, 'Bearer alexa-token');
});

test('ungültiger API-Schlüssel wird verständlich gemeldet', async () => {
  const error = new APIError(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers());
  const { skill } = makeSkill({ scripts: [{ error }] });
  const response = await skill.invoke(envelope(chatRequest('hallo')));
  assert.match(speechOf(response), /API-Schlüssel/);
});

test('400 vom API setzt das Gespräch zurück', async () => {
  const error = new APIError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, 'bad', new Headers());
  const store = new MemoryStore();
  const { skill } = makeSkill({ store, scripts: [{ text: ['Eins.'] }, { error }] });
  await skill.invoke(envelope(chatRequest('erste frage')));
  const before = await store.get('amzn1.ask.account.TEST');
  assert.strictEqual(before.convo.history.length, 2);
  const response = await skill.invoke(envelope(chatRequest('zweite frage')));
  assert.match(speechOf(response), /zurückgesetzt/);
  const after = await store.get('amzn1.ask.account.TEST');
  assert.strictEqual(after.convo.history.length, 0);
});

test('fehlendes Guthaben wird genannt und der Verlauf bleibt', async () => {
  const message = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';
  const error = new APIError(400, { type: 'error', error: { type: 'invalid_request_error', message } }, undefined, new Headers());
  const store = new MemoryStore();
  const { skill } = makeSkill({ store, scripts: [{ text: ['Eins.'] }, { error }] });
  await skill.invoke(envelope(chatRequest('erste frage')));
  const response = await skill.invoke(envelope(chatRequest('zweite frage')));
  assert.match(speechOf(response), /Guthaben/);
  const after = await store.get('amzn1.ask.account.TEST');
  assert.strictEqual(after.convo.history.length, 2);
});

test('Schlüssel für die ganze Organisation wird erklärt', async () => {
  const message = 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use.';
  const error = new APIError(400, { type: 'error', error: { type: 'invalid_request_error', message } }, undefined, new Headers());
  const { skill } = makeSkill({ scripts: [{ error }] });
  const response = await skill.invoke(envelope(chatRequest('hallo')));
  assert.match(speechOf(response), /Workspace/);
});

test('ohne API-Schlüssel gibt es einen Einrichtungshinweis', async () => {
  const skill = createSkill({ config: testConfig({ anthropicApiKey: '' }), store: new MemoryStore(), fetch: fakeFetch(alexaRoutes()), log: silentLog });
  const response = await skill.invoke(envelope(chatRequest('hallo')));
  assert.match(speechOf(response), /ANTHROPIC_API_KEY/);
});

test('Wiederholen sagt die letzte Antwort noch einmal', async () => {
  const { skill } = makeSkill({ scripts: [{ text: ['Die Antwort ist 42.'] }] });
  const first = await skill.invoke(envelope(chatRequest('was ist die antwort')));
  const again = await skill.invoke(envelope(intentRequest('AMAZON.RepeatIntent'), { session: first.sessionAttributes, isNew: false }));
  assert.strictEqual(speechOf(again), 'Die Antwort ist 42.');
});

test('neues Gespräch löscht den Verlauf, behält gemerkte Fakten', async () => {
  const store = new MemoryStore();
  const { skill, client } = makeSkill({
    store,
    scripts: [{ toolUses: [{ name: 'merken', input: { fakt: 'trinkt Kaffee schwarz' } }] }, { text: ['Gemerkt.'] }, { text: ['Hallo.'] }],
  });
  await skill.invoke(envelope(chatRequest('merk dir dass ich kaffee schwarz trinke')));
  await skill.invoke(envelope(intentRequest('NeuesGespraechIntent')));
  await skill.invoke(envelope(chatRequest('hallo')));
  const last = client.calls[2].params;
  assert.strictEqual(last.messages.length, 1);
  assert.match(last.system[1].text, /- trinkt Kaffee schwarz/);
});

test('Stopp beendet sofort', async () => {
  const { skill } = makeSkill({});
  const response = await skill.invoke(envelope(intentRequest('AMAZON.StopIntent')));
  assert.strictEqual(speechOf(response), 'Bis später!');
  assert.strictEqual(response.response.shouldEndSession, true);
});
