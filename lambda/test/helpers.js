'use strict';

require('../src/polyfills');
const { APIUserAbortError } = require('@anthropic-ai/sdk');
const { buildConfig } = require('../src/config');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Nachgebauter Stream des Anthropic-SDK. Ein Skript beschreibt eine Antwort:
 *   { text: ['Hallo ', 'Welt.'], delayMs, toolUses: [{ name, input }], stopReason, content, error }
 */
class FakeStream {
  constructor(script) {
    this.script = script;
    this.listeners = { text: [], streamEvent: [] };
    this.aborted = false;
    this.rejectAbort = null;
  }

  on(event, listener) {
    (this.listeners[event] = this.listeners[event] || []).push(listener);
    return this;
  }

  abort() {
    this.aborted = true;
    if (this.rejectAbort) this.rejectAbort(new APIUserAbortError());
  }

  finalMessage() {
    const script = this.script;
    return new Promise((resolve, reject) => {
      this.rejectAbort = reject;
      (async () => {
        if (script.firstDelayMs) await sleep(script.firstDelayMs);
        if (this.aborted) return;
        if (script.error) {
          reject(script.error);
          return;
        }
        for (const chunk of script.text || []) {
          if (script.delayMs) await sleep(script.delayMs);
          if (this.aborted) return;
          for (const listener of this.listeners.text) listener(chunk);
        }
        for (const name of script.serverTools || []) {
          for (const listener of this.listeners.streamEvent) {
            listener({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv_1', name, input: {} } });
          }
        }
        if (script.afterDelayMs) await sleep(script.afterDelayMs);
        if (this.aborted) return;
        const content = script.content || [];
        if (!script.content) {
          content.push({ type: 'thinking', thinking: '', signature: 'sig' });
          const text = (script.text || []).join('');
          if (text) content.push({ type: 'text', text });
          (script.toolUses || []).forEach((toolUse, index) => {
            content.push({ type: 'tool_use', id: toolUse.id || `toolu_${index + 1}`, name: toolUse.name, input: toolUse.input || {} });
          });
        }
        const stopReason = script.stopReason || ((script.toolUses || []).length ? 'tool_use' : 'end_turn');
        resolve({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stopReason, usage: {} });
      })().catch(reject);
    });
  }
}

/** Fake-Client: handler(params, callNumber) liefert das Skript für jeden Aufruf. */
class FakeClient {
  constructor(handler) {
    this.calls = [];
    this.beta = {
      messages: {
        stream: (params, options) => {
          this.calls.push({ params: JSON.parse(JSON.stringify(params)), options });
          const script = typeof handler === 'function' ? handler(params, this.calls.length) : handler[this.calls.length - 1];
          return new FakeStream(script || { text: ['Okay.'] });
        },
      },
    };
  }
}

function testConfig(overrides = {}) {
  return Object.assign(
    buildConfig({ ANTHROPIC_API_KEY: 'test-key', TIMEZONE: 'Europe/Berlin', WEB_SEARCH: 'true', PROGRESSIVE_RESPONSES: 'true' }),
    overrides,
  );
}

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

/** Fetch-Attrappe: routes ist eine Liste von [Prüfung(url, init), Antwort-Funktion]. */
function fakeFetch(routes, calls = []) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, reply] of routes) {
      if (match(String(url), init)) {
        const { status = 200, body = {} } = await reply(String(url), init);
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        return new Response(status === 204 ? null : text, { status });
      }
    }
    return new Response(JSON.stringify({ error: { message: `unerwartet: ${url}` } }), { status: 404 });
  };
}

let requestCounter = 0;

function envelope(request, { session = {}, accessToken, apiAccessToken = 'alexa-token', userId = 'amzn1.ask.account.TEST', isNew = true } = {}) {
  requestCounter += 1;
  const user = { userId };
  if (accessToken) user.accessToken = accessToken;
  return {
    version: '1.0',
    session: {
      new: isNew,
      sessionId: 'amzn1.echo-api.session.test',
      application: { applicationId: 'amzn1.ask.skill.test' },
      attributes: session,
      user,
    },
    context: {
      System: {
        application: { applicationId: 'amzn1.ask.skill.test' },
        user,
        device: { deviceId: 'device-1', supportedInterfaces: {} },
        apiEndpoint: 'https://api.eu.amazonalexa.com',
        apiAccessToken,
      },
    },
    request: Object.assign(
      { requestId: `amzn1.echo-api.request.${requestCounter}`, timestamp: new Date().toISOString(), locale: 'de-DE' },
      request,
    ),
  };
}

function chatRequest(text) {
  return {
    type: 'IntentRequest',
    intent: { name: 'ChatIntent', confirmationStatus: 'NONE', slots: { anfrage: { name: 'anfrage', value: text, confirmationStatus: 'NONE' } } },
  };
}

function intentRequest(name) {
  return { type: 'IntentRequest', intent: { name, confirmationStatus: 'NONE', slots: {} } };
}

function speechOf(response) {
  const output = response.response && response.response.outputSpeech;
  return output ? output.ssml.replace(/<\/?speak>/g, '') : '';
}

module.exports = { FakeClient, FakeStream, chatRequest, envelope, fakeFetch, intentRequest, silentLog, sleep, speechOf, testConfig };
