'use strict';

// Prüft den Weg über das echte Anthropic-SDK (Streaming, Header, Abbruch) mit einer
// nachgebauten HTTP-Antwort statt der API.
const test = require('node:test');
const assert = require('node:assert');
const { Anthropic } = require('@anthropic-ai/sdk');
const { silentLog, testConfig } = require('./helpers');
const { Conversation } = require('../src/conversation');
const { ToolRegistry } = require('../src/tools');
const { ProgressiveSpeaker } = require('../src/voice');

function sse(events) {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

function messageEvents(blocks, stopReason) {
  const events = [
    {
      type: 'message_start',
      message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
    },
  ];
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const piece of block.pieces) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
    } else if (block.type === 'tool_use') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
      for (const piece of block.json) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } });
    } else if (block.type === 'thinking') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'c2lnbmF0dXJl' } });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
  events.push({ type: 'message_stop' });
  return sse(events);
}

function sseResponse(body, { delayMs = 0, signal } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // Wie bei echtem fetch: Abbruch beendet auch das Lesen des Antwortkörpers.
      let aborted = false;
      if (signal) {
        signal.addEventListener('abort', () => {
          aborted = true;
          controller.error(new Error('This operation was aborted'));
        });
      }
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (aborted) return;
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });
}

function setup(responses, configOverrides = {}) {
  const requests = [];
  const client = new Anthropic({
    apiKey: 'test-key',
    maxRetries: 0,
    fetch: async (url, init) => {
      requests.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
      const next = responses[requests.length - 1];
      return typeof next === 'function' ? next(init) : sseResponse(next);
    },
  });
  const config = testConfig(Object.assign({ fillerAfterMs: 10000, speakAsYouGoAfterMs: 10000 }, configOverrides));
  const tool = {
    name: 'probe',
    phrase: null,
    description: 'Testwerkzeug, gibt die Eingabe zurück.',
    input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    run: async (input) => ({ gefunden: input.q }),
  };
  const registry = new ToolRegistry(config, [tool]);
  const conversation = new Conversation({ client, config, registry, log: silentLog });
  const startedAt = Date.now();
  const deadline = startedAt + config.responseBudgetMs;
  const ctx = {
    config,
    timeZone: 'Europe/Berlin',
    now: new Date(),
    deadline,
    flags: { endSession: false, linkAccount: false, permissionScopes: new Set() },
    log: silentLog,
    canAskForPermission: () => false,
    state: { turn: 1, drafts: {} },
    cache: {},
    profile: { facts: [] },
  };
  const speaker = new ProgressiveSpeaker({ alexa: null, log: silentLog, deadline });
  const run = () =>
    conversation.run({
      system: [{ type: 'text', text: 'System', cache_control: { type: 'ephemeral' } }],
      tools: registry.definitions({ city: 'Köln' }),
      messages: [{ role: 'user', content: [{ type: 'text', text: '[Zeit] Hallo' }] }],
      ctx,
      speaker,
      effort: 'low',
      startedAt,
      deadline,
    });
  return { requests, run };
}

test('SDK: Anfrage enthält Beta-Header, Fallback, Effort und Caching', async () => {
  const { requests, run } = setup([messageEvents([{ type: 'thinking' }, { type: 'text', pieces: ['Hallo ', 'Max.'] }], 'end_turn')]);
  const result = await run();
  assert.strictEqual(result.status, 'done');
  assert.strictEqual(result.text, 'Hallo Max.');
  const request = requests[0];
  assert.match(request.url, /\/v1\/messages(\?beta=true)?$/);
  assert.match(request.headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/);
  assert.strictEqual(request.body.fallbacks, 'default');
  assert.strictEqual(request.body.stream, true);
  assert.deepStrictEqual(request.body.output_config, { effort: 'low' });
  assert.deepStrictEqual(request.body.cache_control, { type: 'ephemeral' });
  assert.strictEqual(request.body.betas, undefined);
  assert.ok(request.body.tools.find((tool) => tool.name === 'probe').eager_input_streaming);
});

test('SDK: gestreamte Werkzeugeingabe wird ausgeführt und mit Denkblock zurückgegeben', async () => {
  const { requests, run } = setup([
    messageEvents([{ type: 'thinking' }, { type: 'tool_use', id: 'toolu_1', name: 'probe', json: ['{"q":', ' "Kal', 'ender"}'] }], 'tool_use'),
    messageEvents([{ type: 'text', pieces: ['Gefunden.'] }], 'end_turn'),
  ]);
  const result = await run();
  assert.strictEqual(result.text, 'Gefunden.');
  const second = requests[1].body.messages;
  assert.strictEqual(second[1].content[0].type, 'thinking');
  assert.strictEqual(second[1].content[0].signature, 'c2lnbmF0dXJl');
  assert.deepStrictEqual(second[1].content[1].input, { q: 'Kalender' });
  assert.match(second[2].content[0].content, /"gefunden":"Kalender"/);
});

test('SDK: Abbruch an der Deadline', async () => {
  const { run } = setup([(init) => sseResponse(messageEvents([{ type: 'text', pieces: ['Zu spät.'] }], 'end_turn'), { delayMs: 800, signal: init.signal })], {
    responseBudgetMs: 200,
    minClaudeCallMs: 50,
  });
  const started = Date.now();
  const result = await run();
  assert.strictEqual(result.status, 'timeout');
  assert.ok(Date.now() - started < 700, `zu langsam abgebrochen: ${Date.now() - started} ms`);
});
