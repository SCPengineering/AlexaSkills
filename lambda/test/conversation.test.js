'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FakeClient, silentLog, testConfig } = require('./helpers');
const { Conversation, prepareAssistantContent } = require('../src/conversation');
const { ToolRegistry } = require('../src/tools');
const { ProgressiveSpeaker } = require('../src/voice');
const { SCOPES } = require('../src/alexa-api');
const { PermissionRequiredError } = require('../src/errors');

function fakeAlexa(spoken, { delayMs = 5, fail = false } = {}) {
  return {
    token: 'token',
    requestId: 'req',
    speakProgressive: async (ssml) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (fail) throw new Error('401');
      spoken.push(ssml);
    },
  };
}

function ctxFor(registryConfig, overrides = {}) {
  return Object.assign(
    {
      config: registryConfig,
      timeZone: 'Europe/Berlin',
      now: new Date(),
      deadline: Date.now() + 7000,
      flags: { endSession: false, linkAccount: false, permissionScopes: new Set() },
      log: silentLog,
      canAskForPermission: () => true,
      state: { turn: 1, drafts: {} },
      cache: {},
      profile: { facts: [] },
      markProfileChanged: () => {},
    },
    overrides,
  );
}

const echoTool = {
  name: 'probe',
  phrase: 'Ich schaue nach.',
  description: 'Testwerkzeug, gibt die Eingabe zurück.',
  input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  run: async (input) => ({ antwort: `Ergebnis für ${input.q}` }),
};

function setup({ config: overrides = {}, tools = [echoTool], scripts, alexa } = {}) {
  const config = testConfig(Object.assign({ fillerAfterMs: 2500, speakAsYouGoAfterMs: 3500 }, overrides));
  const registry = new ToolRegistry(config, tools);
  const client = new FakeClient(scripts);
  const conversation = new Conversation({ client, config, registry, log: silentLog });
  const spoken = [];
  const startedAt = Date.now();
  const deadline = startedAt + config.responseBudgetMs;
  const speaker = new ProgressiveSpeaker({ alexa: alexa || fakeAlexa(spoken), log: silentLog, deadline });
  const ctx = ctxFor(config, { deadline });
  const run = (messages) =>
    conversation.run({ system: [{ type: 'text', text: 'System' }], tools: registry.definitions({}), messages, ctx, speaker, effort: 'low', startedAt, deadline });
  return { config, client, conversation, speaker, spoken, ctx, run };
}

const question = [{ role: 'user', content: [{ type: 'text', text: '[Zeit] Hallo?' }] }];

test('einfache Antwort ohne Werkzeuge', async () => {
  const { run, client } = setup({ scripts: [{ text: ['Hallo ', 'Max!'] }] });
  const result = await run(question);
  assert.strictEqual(result.status, 'done');
  assert.strictEqual(result.text, 'Hallo Max!');
  const params = client.calls[0].params;
  assert.strictEqual(params.model, 'claude-opus-5-5');
  assert.deepStrictEqual(params.output_config, { effort: 'low' });
  assert.deepStrictEqual(params.cache_control, { type: 'ephemeral' });
  assert.strictEqual(params.fallbacks, 'default');
  assert.deepStrictEqual(params.betas, ['server-side-fallback-2026-07-01']);
  assert.strictEqual(params.thinking, undefined);
  assert.strictEqual(params.tool_choice, undefined);
  assert.strictEqual(result.messages.length, 2);
});

test('kein Fallback-Parameter bei Modellen ohne serverseitigen Fallback', async () => {
  const { run, client } = setup({ config: { model: 'claude-haiku-5-5' }, scripts: [{ text: ['Hi.'] }] });
  await run(question);
  assert.strictEqual(client.calls[0].params.fallbacks, undefined);
  assert.strictEqual(client.calls[0].params.betas, undefined);
});

test('Werkzeugrunde: Denkblöcke bleiben im laufenden Zug erhalten', async () => {
  const { run, client } = setup({
    scripts: [{ toolUses: [{ name: 'probe', input: { q: 'Kalender' } }] }, { text: ['Du hast frei.'] }],
  });
  const result = await run(question);
  assert.strictEqual(result.status, 'done');
  assert.strictEqual(result.text, 'Du hast frei.');
  const second = client.calls[1].params.messages;
  assert.strictEqual(second.length, 3);
  assert.strictEqual(second[1].content[0].type, 'thinking');
  assert.strictEqual(second[2].content[0].type, 'tool_result');
  assert.match(second[2].content[0].content, /Ergebnis für Kalender/);
  // Systemprompt und Werkzeuge bleiben innerhalb des Zuges byte-gleich.
  assert.strictEqual(JSON.stringify(client.calls[0].params.system), JSON.stringify(client.calls[1].params.system));
  assert.strictEqual(JSON.stringify(client.calls[0].params.tools), JSON.stringify(client.calls[1].params.tools));
});

test('ungültige Werkzeugeingaben gehen als Fehler an Claude zurück', async () => {
  const { run, client } = setup({ scripts: [{ toolUses: [{ name: 'probe', input: {} }] }, { text: ['Hoppla.'] }] });
  await run(question);
  const result = client.calls[1].params.messages[2].content[0];
  assert.strictEqual(result.is_error, true);
  assert.match(result.content, /fehlt/);
});

test('Zwischentext vor einem Werkzeug wird sofort gesprochen', async () => {
  const { run, spoken, speaker } = setup({
    scripts: [{ text: ['Ich schaue in deinen Kalender.'], toolUses: [{ name: 'probe', input: { q: 'x' } }] }, { text: ['Du hast frei.'] }],
  });
  const result = await run(question);
  assert.strictEqual(await speaker.flush(500), '');
  assert.deepStrictEqual(spoken, ['Ich schaue in deinen Kalender.']);
  assert.strictEqual(result.text, 'Du hast frei.');
});

test('Füllsatz, wenn Claude lange braucht', async () => {
  const { run, spoken, speaker } = setup({ config: { fillerAfterMs: 50 }, scripts: [{ firstDelayMs: 200, text: ['Fertig.'] }] });
  const result = await run(question);
  await speaker.flush(500);
  assert.strictEqual(spoken.length, 1);
  assert.ok(['Moment.', 'Einen Augenblick.', 'Sekunde.'].includes(spoken[0]));
  assert.strictEqual(result.text, 'Fertig.');
});

test('lange Antworten werden satzweise vorab gesprochen, der letzte Satz bleibt', async () => {
  const { run, spoken, speaker } = setup({
    config: { speakAsYouGoAfterMs: 0, fillerAfterMs: 5000 },
    scripts: [{ text: ['Erster Satz. ', 'Zweiter Satz. ', 'Dritter Satz. ', 'Letzter Satz.'], delayMs: 5 }],
  });
  const result = await run(question);
  assert.strictEqual(await speaker.flush(500), '');
  assert.strictEqual(spoken.join(' '), 'Erster Satz. Zweiter Satz.');
  assert.strictEqual(speaker.deliveredAnswer, 'Erster Satz. Zweiter Satz.');
  assert.strictEqual(result.text, 'Dritter Satz. Letzter Satz.');
});

test('Zeitablauf: fertige Sätze retten und Fortsetzung anbieten', async () => {
  const { run } = setup({
    config: { responseBudgetMs: 300, speakAsYouGoAfterMs: 10000, fillerAfterMs: 10000, minClaudeCallMs: 50 },
    scripts: [{ text: ['Das ist der Anfang. ', 'Und hier geht', ' es weiter'], delayMs: 120 }],
  });
  const result = await run(question);
  assert.strictEqual(result.status, 'timeout');
  assert.strictEqual(result.text, 'Das ist der Anfang.');
  const last = result.messages[result.messages.length - 1];
  assert.deepStrictEqual(last, { role: 'assistant', content: [{ type: 'text', text: 'Das ist der Anfang.' }] });
});

test('Zeitablauf ohne Text liefert leeren Text und behält den Stand', async () => {
  const { run } = setup({
    config: { responseBudgetMs: 200, fillerAfterMs: 10000, minClaudeCallMs: 50 },
    scripts: [{ firstDelayMs: 1000, text: ['Zu spät.'] }],
  });
  const result = await run(question);
  assert.strictEqual(result.status, 'timeout');
  assert.strictEqual(result.text, '');
  assert.strictEqual(result.partial, false);
});

test('Erinnerung ohne Freigabe: Zug pausiert für die Sprach-Abfrage', async () => {
  const reminderTool = {
    name: 'erinnerung_probe',
    phrase: null,
    description: 'Testwerkzeug für Erinnerungen.',
    input_schema: { type: 'object', properties: {} },
    run: async () => {
      throw new PermissionRequiredError(SCOPES.reminders, 'Erinnerungen');
    },
  };
  const { run } = setup({ tools: [echoTool, reminderTool], scripts: [{ toolUses: [{ name: 'probe', input: { q: 'a' } }, { name: 'erinnerung_probe' }] }] });
  const result = await run(question);
  assert.strictEqual(result.status, 'permission');
  assert.strictEqual(result.scope, SCOPES.reminders);
  assert.strictEqual(result.results.length, 2);
  assert.strictEqual(result.results[0].tool_use_id, 'toolu_1');
  assert.strictEqual(result.results[1], null);
  assert.strictEqual(result.messages[result.messages.length - 1].role, 'assistant');
});

test('gespraech_beenden mit fertiger Antwort braucht keinen zweiten Aufruf', async () => {
  const endTool = require('../src/tools/session')[0];
  const { run, client, ctx } = setup({ tools: [endTool], scripts: [{ text: ['Tschüss!'], toolUses: [{ name: 'gespraech_beenden' }] }] });
  const result = await run(question);
  assert.strictEqual(client.calls.length, 1);
  assert.strictEqual(result.text, 'Tschüss!');
  assert.strictEqual(ctx.flags.endSession, true);
});

test('Ablehnung ergibt eine kurze Absage', async () => {
  const { run } = setup({ scripts: [{ content: [], stopReason: 'refusal' }] });
  const result = await run(question);
  assert.strictEqual(result.status, 'refusal');
  assert.match(result.text, /nicht helfen/);
});

test('abgeschnittene Werkzeugaufrufe werden nicht ausgeführt', async () => {
  let ran = false;
  const tool = Object.assign({}, echoTool, { run: async () => { ran = true; return 'x'; } });
  const { run } = setup({ tools: [tool], scripts: [{ text: ['Moment.'], toolUses: [{ name: 'probe', input: { q: 'a' } }], stopReason: 'max_tokens' }] });
  const result = await run(question);
  assert.strictEqual(ran, false);
  assert.strictEqual(result.status, 'done');
});

test('Websuche wird angesagt', async () => {
  const { run, spoken, speaker } = setup({
    config: { fillerAfterMs: 100 },
    scripts: [{ firstDelayMs: 30, serverTools: ['web_search'], afterDelayMs: 200, text: [], content: [{ type: 'text', text: 'Bayern hat gewonnen.' }] }],
  });
  const result = await run(question);
  await speaker.flush(500);
  assert.deepStrictEqual(spoken, ['Ich schaue kurz im Netz nach.']);
  assert.strictEqual(result.text, 'Bayern hat gewonnen.');
});

test('nach einem Fallback mitten in der Antwort fallen Blöcke davor weg', () => {
  const content = [
    { type: 'thinking', thinking: '', signature: 'a' },
    { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
    { type: 'tool_use', id: 't1', name: 'probe', input: {} },
    { type: 'text', text: 'Teil' },
    { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' }, trigger: {} },
    { type: 'text', text: ' Rest' },
    { type: 'tool_use', id: 't2', name: 'probe', input: { q: 'x' } },
  ];
  const prepared = prepareAssistantContent(content);
  assert.deepStrictEqual(prepared.content.map((b) => b.type), ['text', 'fallback', 'text', 'tool_use']);
  assert.deepStrictEqual(prepared.toolUses.map((b) => b.id), ['t2']);
});

test('fehlgeschlagene Zwischenansagen landen in der finalen Antwort', async () => {
  const spoken = [];
  const { run, speaker } = setup({
    config: { speakAsYouGoAfterMs: 0, fillerAfterMs: 5000 },
    alexa: fakeAlexa(spoken, { fail: true }),
    scripts: [{ text: ['Eins. ', 'Zwei. ', 'Drei.'], delayMs: 5 }],
  });
  const result = await run(question);
  const unsent = await speaker.flush(200);
  assert.strictEqual(`${unsent} ${result.text}`, 'Eins. Zwei. Drei.');
});
