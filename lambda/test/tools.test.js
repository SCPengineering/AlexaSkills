'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { silentLog, testConfig } = require('./helpers');
const { ALL_TOOLS, ToolRegistry, coerce } = require('../src/tools');
const { SCOPES } = require('../src/alexa-api');
const { AccountLinkRequiredError, PermissionRequiredError } = require('../src/errors');
const { buildReminderRequest } = require('../src/tools/reminders');
const { buildMime, decodeBase64Url, extractBody, stripQuoted } = require('../src/tools/mail').helpers;

function baseCtx(overrides = {}) {
  return Object.assign(
    {
      config: testConfig(),
      timeZone: 'Europe/Berlin',
      now: new Date('2026-12-06T17:00:00Z'),
      deadline: Date.now() + 5000,
      flags: { endSession: false, linkAccount: false, permissionScopes: new Set() },
      log: silentLog,
      canAskForPermission: () => true,
      state: { turn: 3, drafts: {} },
      cache: {},
      profile: { facts: [] },
      markProfileChanged: () => {},
    },
    overrides,
  );
}

test('alle Werkzeuge haben gültige, eindeutige Definitionen', () => {
  const names = new Set();
  for (const tool of ALL_TOOLS) {
    assert.match(tool.name, /^[a-z_]{3,64}$/);
    assert.ok(!names.has(tool.name), `doppelt: ${tool.name}`);
    names.add(tool.name);
    assert.ok(tool.description.length > 20, tool.name);
    assert.strictEqual(tool.input_schema.type, 'object');
    assert.strictEqual(typeof tool.run, 'function');
  }
});

test('definitions: eager_input_streaming und Websuche mit Ort', () => {
  const registry = new ToolRegistry(testConfig());
  const defs = registry.definitions({ city: 'Köln' });
  const custom = defs.filter((d) => !d.type);
  assert.ok(custom.every((d) => d.eager_input_streaming === true));
  const search = defs.find((d) => d.name === 'web_search');
  assert.strictEqual(search.type, 'web_search_20250305');
  assert.deepStrictEqual(search.user_location, { type: 'approximate', city: 'Köln', country: 'DE', timezone: 'Europe/Berlin' });
  // Ohne Ort keine Ortsangabe, aber gleiche Reihenfolge (Prompt-Cache)
  const plain = registry.definitions({});
  assert.deepStrictEqual(plain.map((d) => d.name), defs.map((d) => d.name));
});

test('coerce prüft Pflichtfelder, Aufzählungen und Zahlen', () => {
  const schema = {
    type: 'object',
    properties: { a: { type: 'string', enum: ['x', 'y'] }, n: { type: 'integer' }, b: { type: 'boolean' }, l: { type: 'array', items: { type: 'string' } } },
    required: ['a'],
  };
  assert.deepStrictEqual(coerce(schema, { a: 'x', n: '4,6', b: 'ja', l: 'eins' }, 'e'), { value: { a: 'x', n: 5, b: true, l: ['eins'] } });
  assert.match(coerce(schema, { n: 1 }, 'e').error, /e\.a fehlt/);
  assert.match(coerce(schema, { a: 'z' }, 'e').error, /eines von x, y/);
  assert.match(coerce(schema, { a: 'x', n: 'viel' }, 'e').error, /Zahl/);
});

test('execute meldet fehlende Google-Verknüpfung und setzt die Karte', async () => {
  const tool = { name: 'probe', description: 'x'.repeat(30), input_schema: { type: 'object', properties: {} }, run: async () => { throw new AccountLinkRequiredError(); } };
  const registry = new ToolRegistry(testConfig(), [tool]);
  const ctx = baseCtx();
  const { result } = await registry.execute({ id: 't1', name: 'probe', input: {} }, ctx);
  assert.strictEqual(result.is_error, true);
  assert.match(result.content, /Google/);
  assert.strictEqual(ctx.flags.linkAccount, true);
});

test('execute: Erinnerungen ohne Freigabe führen zur Sprach-Abfrage, Adresse zur Karte', async () => {
  const reminder = { name: 'r', description: 'x'.repeat(30), input_schema: { type: 'object', properties: {} }, run: async () => { throw new PermissionRequiredError(SCOPES.reminders, 'Erinnerungen'); } };
  const address = { name: 'a', description: 'x'.repeat(30), input_schema: { type: 'object', properties: {} }, run: async () => { throw new PermissionRequiredError(SCOPES.address, 'Geräteadresse'); } };
  const registry = new ToolRegistry(testConfig(), [reminder, address]);
  const ctx = baseCtx();
  assert.deepStrictEqual(await registry.execute({ id: '1', name: 'r', input: {} }, ctx), { permission: SCOPES.reminders });
  const { result } = await registry.execute({ id: '2', name: 'a', input: {} }, ctx);
  assert.strictEqual(result.is_error, true);
  assert.ok(ctx.flags.permissionScopes.has(SCOPES.address));
  // Wenn nicht gefragt werden darf, wird auch für Erinnerungen eine Karte daraus.
  const noAsk = baseCtx({ canAskForPermission: () => false });
  const second = await registry.execute({ id: '3', name: 'r', input: {} }, noAsk);
  assert.strictEqual(second.result.is_error, true);
  assert.ok(noAsk.flags.permissionScopes.has(SCOPES.reminders));
});

test('execute bricht langsame Werkzeuge ab', async () => {
  const slow = { name: 'langsam', description: 'x'.repeat(30), input_schema: { type: 'object', properties: {} }, run: () => new Promise((resolve) => setTimeout(resolve, 2000)) };
  const registry = new ToolRegistry(testConfig({ toolTimeoutMs: 300 }), [slow]);
  const started = Date.now();
  const { result } = await registry.execute({ id: '1', name: 'langsam', input: {} }, baseCtx());
  assert.ok(Date.now() - started < 1500);
  assert.match(result.content, /Zeitüberschreitung/);
});

test('Erinnerung werktags um 6:30 wird zu einer RRULE', () => {
  const body = buildReminderRequest(
    { text: 'Aufstehen!', wiederholung: { rhythmus: 'werktags', uhrzeit: '6:30' } },
    { timeZone: 'Europe/Berlin', now: new Date('2026-12-06T17:00:00Z'), locale: 'de-DE' },
  );
  assert.strictEqual(body.trigger.type, 'SCHEDULED_ABSOLUTE');
  assert.strictEqual(body.trigger.timeZoneId, 'Europe/Berlin');
  assert.deepStrictEqual(body.trigger.recurrence.recurrenceRules, ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=6;BYMINUTE=30;BYSECOND=0;INTERVAL=1;']);
  assert.strictEqual(body.trigger.recurrence.startDateTime, '2026-12-06T18:00:00.000');
  assert.strictEqual(body.alertInfo.spokenInfo.content[0].text, 'Aufstehen!');
});

test('Erinnerung zu einem Zeitpunkt und relativ', () => {
  const opts = { timeZone: 'Europe/Berlin', now: new Date('2026-12-06T17:00:00Z'), locale: 'de-DE' };
  const absolute = buildReminderRequest({ text: 'Müll', zeitpunkt: '2026-12-07T07:15' }, opts);
  assert.strictEqual(absolute.trigger.scheduledTime, '2026-12-07T07:15:00.000');
  const relative = buildReminderRequest({ text: 'Pizza', in_minuten: 12 }, opts);
  assert.deepStrictEqual(relative.trigger, { type: 'SCHEDULED_RELATIVE', offsetInSeconds: 720 });
  assert.throws(() => buildReminderRequest({ text: 'Zu spät', zeitpunkt: '2026-12-06T10:00' }, opts), /Vergangenheit/);
});

test('Mail senden geht erst in einem späteren Zug', async () => {
  const send = ALL_TOOLS.find((tool) => tool.name === 'mail_entwurf_senden');
  let sent = false;
  const google = { sendDraft: async () => { sent = true; return { id: 'm1', threadId: 't1' }; } };
  const sameTurn = baseCtx({ google, state: { turn: 4, drafts: { d1: 4 } } });
  await assert.rejects(() => send.run({ entwurf_id: 'd1' }, sameTurn), /Zustimmung|bestätigt|nächsten/);
  assert.strictEqual(sent, false);
  const later = baseCtx({ google, state: { turn: 5, drafts: { d1: 4 } } });
  await send.run({ entwurf_id: 'd1' }, later);
  assert.strictEqual(sent, true);
});

test('Mail-Hilfen: MIME mit Umlauten, Textauszug, Zitate', () => {
  const raw = buildMime({ to: 'Anna Müller <anna@example.com>', subject: 'Grüße', body: 'Hallo Anna,\nbis Montag!' });
  const decoded = decodeBase64Url(raw);
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
  assert.match(decoded, /To: =\?UTF-8\?B\?.+\?= <anna@example\.com>/);
  assert.match(decoded, /Content-Type: text\/plain; charset="UTF-8"/);
  const bodyPart = decoded.split('\r\n\r\n')[1];
  assert.strictEqual(Buffer.from(bodyPart.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Hallo Anna,\nbis Montag!');
  const body = extractBody({
    mimeType: 'multipart/alternative',
    parts: [
      { mimeType: 'text/html', body: { data: Buffer.from('<p>HTML</p>').toString('base64url') } },
      { mimeType: 'text/plain', body: { data: Buffer.from('Nur Text').toString('base64url') } },
    ],
  });
  assert.strictEqual(body.trim(), 'Nur Text');
  assert.strictEqual(stripQuoted('Antwort oben\n\nAm 5. Dez. schrieb Anna:\n> alt').trim(), 'Antwort oben');
});

test('Einkaufsliste findet auch eine Liste namens "Einkauf" und legt sonst eine an', async () => {
  const add = ALL_TOOLS.find((tool) => tool.name === 'aufgaben_hinzufuegen');
  const inserted = [];
  const created = [];
  const google = {
    listTaskLists: async () => ({ items: [{ id: 'std', title: 'Meine Aufgaben' }, { id: 'ek', title: 'Einkauf' }] }),
    createTaskList: async (title) => {
      created.push(title);
      return { id: 'neu', title };
    },
    insertTask: async (listId, body) => {
      inserted.push([listId, body.title]);
      return { title: body.title };
    },
  };
  const first = await add.run({ eintraege: ['Milch', 'Eier'], liste: 'Einkaufsliste' }, baseCtx({ google }));
  assert.deepStrictEqual(first, { liste: 'Einkauf', hinzugefuegt: ['Milch', 'Eier'] });
  assert.deepStrictEqual(inserted, [['ek', 'Milch'], ['ek', 'Eier']]);
  const second = await add.run({ eintraege: ['Steuer machen'], liste: 'Projekte' }, baseCtx({ google }));
  assert.strictEqual(second.liste_neu_angelegt, true);
  assert.deepStrictEqual(created, ['Projekte']);
});
