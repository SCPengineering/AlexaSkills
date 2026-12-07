'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Der Helfer läuft bei Google (Apps Script). Hier läuft er mit nachgebauten Apps-Script-Diensten.
const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'helper', 'apps-script', 'Code.gs'), 'utf8');

function appsScript({ now = Date.parse('2026-12-07T17:00:00Z'), fetchReply } = {}) {
  const props = new Map([
    ['HELPER_SECRET', 'ein-langes-geheimnis-123'],
    ['ALEXA_CLIENT_ID', 'amzn1.application-oa2-client.test'],
    ['ALEXA_CLIENT_SECRET', 'geheim'],
  ]);
  const cache = new Map();
  const triggers = [];
  const fetches = [];
  let triggerCounter = 0;
  const clock = { now };
  const makeTrigger = (handler, at) => {
    triggerCounter += 1;
    const trigger = { id: `trigger-${triggerCounter}`, handler, at, getUniqueId: () => trigger.id, getHandlerFunction: () => handler };
    triggers.push(trigger);
    return trigger;
  };
  const sandbox = {
    console: { log() {}, warn() {} },
    JSON,
    Math,
    Object,
    String,
    Number,
    isFinite,
    encodeURIComponent,
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.now]));
      }

      static now() {
        return clock.now;
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (props.has(key) ? props.get(key) : null),
        setProperty: (key, value) => props.set(key, String(value)),
        deleteProperty: (key) => props.delete(key),
        getProperties: () => Object.fromEntries(props),
      }),
    },
    CacheService: {
      getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    ScriptApp: {
      newTrigger: (handler) => ({
        timeBased: () => ({
          at: (date) => ({ create: () => makeTrigger(handler, date.getTime()) }),
          after: (ms) => ({ create: () => makeTrigger(handler, clock.now + ms) }),
        }),
      }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (trigger) => triggers.splice(triggers.indexOf(trigger), 1),
    },
    UrlFetchApp: {
      fetch: (url, options) => {
        fetches.push({ url, options });
        const reply = url.includes('/auth/o2/token') ? { code: 200, body: { access_token: 'Atc|lwa', expires_in: 3600 } } : fetchReply ? fetchReply(url, options) : { code: 202, body: '' };
        return { getResponseCode: () => reply.code, getContentText: () => (typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)) };
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, setMimeType() {
        return this;
      } }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  const post = (payload) => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(payload) } }).text);
  return { sandbox, props, triggers, fetches, clock, post };
}

const SECRET = 'ein-langes-geheimnis-123';

test('Helfer: ohne Geheimnis nichts, Auftrag planen ist wiederholbar', () => {
  const { post, triggers, props, clock } = appsScript();
  assert.deepStrictEqual(post({ secret: 'falsch', action: 'ping' }), { ok: false, error: 'Nicht berechtigt' });
  assert.deepStrictEqual(post({ secret: SECRET, action: 'ping' }), { ok: true });
  const at = clock.now + 3 * 3600000;
  const job = { id: 'auftrag1', at, userId: 'amzn1.ask.account.X', data: { jobId: 'auftrag1' } };
  assert.deepStrictEqual(post({ secret: SECRET, action: 'schedule', job }), { ok: true, id: 'auftrag1', at });
  assert.deepStrictEqual(post({ secret: SECRET, action: 'schedule', job }), { ok: true, id: 'auftrag1' });
  assert.strictEqual(triggers.length, 1);
  assert.strictEqual(triggers[0].at, at);
  assert.strictEqual(JSON.parse(props.get('job_auftrag1')).userId, 'amzn1.ask.account.X');
  assert.deepStrictEqual(post({ secret: SECRET, action: 'schedule', job: { id: 'x' } }), { ok: false, error: 'Auftrag unvollständig' });
});

test('Helfer: weckt den Skill zur Zeit über Skill Messaging und räumt auf', () => {
  const { post, sandbox, triggers, fetches, props, clock } = appsScript();
  const at = clock.now + 3600000;
  post({ secret: SECRET, action: 'schedule', job: { id: 'auftrag1', at, userId: 'amzn1.ask.account.X', data: { jobId: 'auftrag1' } } });

  // Läuft der Trigger zu früh, kommt ein neuer und es wird nichts gesendet.
  sandbox.runDueJobs({ triggerUid: triggers[0].id });
  assert.strictEqual(fetches.length, 0);
  assert.strictEqual(triggers.length, 1);
  assert.strictEqual(triggers[0].at, at);

  clock.now = at + 1000;
  sandbox.runDueJobs({ triggerUid: triggers[0].id });
  const [token, message] = fetches;
  assert.strictEqual(token.url, 'https://api.amazon.com/auth/o2/token');
  assert.deepStrictEqual(Object.assign({}, token.options.payload), {
    grant_type: 'client_credentials',
    client_id: 'amzn1.application-oa2-client.test',
    client_secret: 'geheim',
    scope: 'alexa:skill_messaging',
  });
  assert.strictEqual(message.url, 'https://api.eu.amazonalexa.com/v1/skillmessages/users/amzn1.ask.account.X');
  assert.strictEqual(message.options.headers.Authorization, 'Bearer Atc|lwa');
  assert.deepStrictEqual(JSON.parse(message.options.payload), { data: { jobId: 'auftrag1' }, expiresAfterSeconds: 3600 });
  assert.strictEqual(props.has('job_auftrag1'), false);
  assert.strictEqual(triggers.length, 0);
});

test('Helfer: wiederholt bei Störungen, gibt bei dauerhaften Fehlern auf, Abbrechen löscht', () => {
  let code = 500;
  const { post, sandbox, triggers, props, clock } = appsScript({ fetchReply: () => ({ code, body: 'kaputt' }) });
  post({ secret: SECRET, action: 'schedule', job: { id: 'auftrag1', at: clock.now + 60000, userId: 'u1', data: { jobId: 'auftrag1' } } });
  clock.now += 61000;
  sandbox.runDueJobs({ triggerUid: triggers[0].id });
  const retry = JSON.parse(props.get('job_auftrag1'));
  assert.strictEqual(retry.tries, 1);
  assert.strictEqual(retry.at, clock.now + 5 * 60000);
  assert.strictEqual(triggers.length, 1);

  code = 403;
  clock.now = retry.at + 1000;
  sandbox.runDueJobs({ triggerUid: triggers[0].id });
  assert.strictEqual(props.has('job_auftrag1'), false);
  assert.strictEqual(triggers.length, 0);

  post({ secret: SECRET, action: 'schedule', job: { id: 'auftrag2', at: clock.now + 600000, userId: 'u1', data: { jobId: 'auftrag2' } } });
  assert.deepStrictEqual(post({ secret: SECRET, action: 'cancel', id: 'auftrag2' }), { ok: true });
  assert.strictEqual(props.has('job_auftrag2'), false);
  assert.strictEqual(triggers.length, 0);
});
