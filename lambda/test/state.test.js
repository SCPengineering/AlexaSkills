'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { silentLog, testConfig } = require('./helpers');
const { MemoryStore } = require('../src/store');
const { StateManager, compactHistoryForSession, sanitizeHistory } = require('../src/state');

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });

test('sanitizeHistory entfernt Denk- und Serverblöcke, behält Werkzeugpaare', () => {
  const history = [
    user('Was kam heute rein?'),
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'abc' },
        { type: 'text', text: 'Ich schaue nach.', citations: [{ type: 'x' }] },
        { type: 'tool_use', id: 't1', name: 'mails_abrufen', input: {} },
      ],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(5000) }] },
    {
      role: 'assistant',
      content: [
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'a' } },
        { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
        { type: 'text', text: 'Zwei Mails.' },
      ],
    },
  ];
  const clean = sanitizeHistory(history);
  assert.strictEqual(clean.length, 4);
  assert.deepStrictEqual(clean[1].content, [
    { type: 'text', text: 'Ich schaue nach.' },
    { type: 'tool_use', id: 't1', name: 'mails_abrufen', input: {} },
  ]);
  assert.ok(clean[2].content[0].content.length < 3100);
  assert.deepStrictEqual(clean[3].content, [{ type: 'text', text: 'Zwei Mails.' }]);
  // Zweimal aufbereiten ändert nichts (wichtig für den Prompt-Cache).
  assert.deepStrictEqual(sanitizeHistory(clean), clean);
});

test('sanitizeHistory entfernt offene Werkzeugaufrufe und führt Rollen zusammen', () => {
  const history = [
    user('Tschüss'),
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Bis bald!' },
        { type: 'tool_use', id: 'end', name: 'gespraech_beenden', input: {} },
      ],
    },
    user('Hallo nochmal'),
  ];
  const clean = sanitizeHistory(history);
  assert.deepStrictEqual(clean, [user('Tschüss'), { role: 'assistant', content: [{ type: 'text', text: 'Bis bald!' }] }, user('Hallo nochmal')]);
});

test('sanitizeHistory: Werkzeugergebnis am Ende wird mit der nächsten Frage zusammengeführt', () => {
  const history = [
    user('Termine?'),
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'kalender_termine', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[]' }] },
    user('weiter'),
  ];
  const clean = sanitizeHistory(history);
  assert.strictEqual(clean.length, 3);
  assert.deepStrictEqual(clean[2].content.map((b) => b.type), ['tool_result', 'text']);
});

test('sanitizeHistory kürzt auf die letzten Züge und beginnt mit dem Nutzer', () => {
  const history = [];
  for (let i = 0; i < 12; i += 1) {
    history.push(user(`Frage ${i}`));
    history.push({ role: 'assistant', content: [{ type: 'text', text: `Antwort ${i}` }] });
  }
  const clean = sanitizeHistory(history, { maxTurns: 3 });
  assert.strictEqual(clean.length, 6);
  assert.strictEqual(clean[0].content[0].text, 'Frage 9');
});

test('compactHistoryForSession behält nur Text', () => {
  const history = [
    user('Termine?'),
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'kalender_termine', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[]' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Heute nichts.' }] },
  ];
  assert.deepStrictEqual(compactHistoryForSession(history, 4), [user('Termine?'), { role: 'assistant', content: [{ type: 'text', text: 'Heute nichts.' }] }]);
});

function attributesManager(initial = {}) {
  let attributes = initial;
  return {
    getSessionAttributes: () => attributes,
    setSessionAttributes: (value) => {
      attributes = value;
    },
    get current() {
      return attributes;
    },
  };
}

test('StateManager speichert Profil und Gespräch in der Datenbank und lässt Sitzungsattribute stehen', async () => {
  const store = new MemoryStore();
  const config = testConfig();
  const attrs = attributesManager({ mode: 'launch' });
  const state = await new StateManager({ store, attributesManager: attrs, userId: 'u1', config, log: silentLog }).load();
  state.profile.facts.push('mag Tee');
  state.nextTurn();
  state.setHistory([user('Hallo'), { role: 'assistant', content: [{ type: 'text', text: 'Hi!' }] }]);
  await state.save();
  assert.deepStrictEqual(attrs.current, { mode: 'launch' });
  const again = await new StateManager({ store, attributesManager: attributesManager(), userId: 'u1', config, log: silentLog }).load();
  assert.deepStrictEqual(again.profile.facts, ['mag Tee']);
  assert.strictEqual(again.convo.turn, 1);
  assert.strictEqual(again.convo.history.length, 2);
});

test('StateManager verwirft alte Gespräche, behält aber den Zugzähler', async () => {
  const store = new MemoryStore();
  const config = testConfig({ contextTtlMinutes: 30 });
  await store.put('u1', { profile: { facts: ['x'] }, convo: { turn: 7, updatedAt: Date.now() - 31 * 60 * 1000, history: [user('alt')], drafts: { d: 7 } } });
  const state = await new StateManager({ store, attributesManager: attributesManager(), userId: 'u1', config, log: silentLog }).load();
  assert.strictEqual(state.convo.turn, 7);
  assert.deepStrictEqual(state.convo.history, []);
  assert.deepStrictEqual(state.convo.drafts, {});
  assert.deepStrictEqual(state.profile.facts, ['x']);
});

test('StateManager ohne Datenbank nutzt kompakte Sitzungsattribute', async () => {
  const config = testConfig();
  const attrs = attributesManager({ mode: 'oneshot' });
  const state = await new StateManager({ store: null, attributesManager: attrs, userId: 'u1', config, log: silentLog }).load();
  state.setHistory([
    user('Termine?'),
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'kalender_termine', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[]' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Heute nichts.' }] },
  ]);
  await state.save();
  assert.strictEqual(attrs.current.mode, 'oneshot');
  assert.strictEqual(attrs.current.claude.convo.history.length, 2);
  const again = await new StateManager({ store: null, attributesManager: attrs, userId: 'u1', config, log: silentLog }).load();
  assert.strictEqual(again.convo.history[1].content[0].text, 'Heute nichts.');
});

test('StateManager überschreibt nichts, wenn das Laden scheitert', async () => {
  let puts = 0;
  const brokenStore = { get: async () => { throw new Error('kaputt'); }, put: async () => { puts += 1; } };
  const state = await new StateManager({ store: brokenStore, attributesManager: attributesManager(), userId: 'u1', config: testConfig(), log: silentLog }).load();
  await state.save();
  assert.strictEqual(puts, 0);
});
