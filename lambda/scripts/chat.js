#!/usr/bin/env node
'use strict';

// Den Skill im Terminal ausprobieren, ohne Echo und ohne Alexa-Konsole. Jede Eingabe geht wie
// eine gesprochene Anfrage an den Skill; ausgegeben wird, was Alexa sagen würde.
//
//   cd lambda && npm install && npm run chat
//
// Braucht ANTHROPIC_API_KEY (in lambda/.env oder als Umgebungsvariable). Mit GOOGLE_ACCESS_TOKEN
// (ein OAuth-Zugriffstoken mit den Google-Scopes aus der README) gehen auch Kalender, Mails,
// Aufgaben und Kontakte. Alexa-Funktionen wie Erinnerungen und Timer gibt es hier nicht.
//
// Befehle: /start (Skill öffnen), /briefing, /ja, /nein, /weiter, /neu, /nochmal, /stopp, /exit

require('../src/polyfills');
const crypto = require('crypto');
const readline = require('readline');
const { getConfig } = require('../src/config');
const { MemoryStore } = require('../src/store');
const { createSkill } = require('../src/skill');

const COMMANDS = {
  '/briefing': { intent: 'BriefingIntent' },
  '/ja': { intent: 'AMAZON.YesIntent' },
  '/nein': { intent: 'AMAZON.NoIntent' },
  '/weiter': { intent: 'WeiterIntent' },
  '/neu': { intent: 'NeuesGespraechIntent' },
  '/nochmal': { intent: 'AMAZON.RepeatIntent' },
  '/hilfe': { intent: 'AMAZON.HelpIntent' },
  '/stopp': { intent: 'AMAZON.StopIntent' },
};

const userId = 'amzn1.ask.account.TERMINAL';
let session = null;

function buildEnvelope(request) {
  if (!session) session = { sessionId: `amzn1.echo-api.session.${crypto.randomUUID()}`, attributes: {}, isNew: true };
  const user = { userId };
  if (process.env.GOOGLE_ACCESS_TOKEN) user.accessToken = process.env.GOOGLE_ACCESS_TOKEN;
  const envelope = {
    version: '1.0',
    session: {
      new: session.isNew,
      sessionId: session.sessionId,
      application: { applicationId: 'amzn1.ask.skill.terminal' },
      attributes: session.attributes,
      user,
    },
    context: {
      System: {
        application: { applicationId: 'amzn1.ask.skill.terminal' },
        user,
        device: { deviceId: 'terminal', supportedInterfaces: {} },
        apiEndpoint: 'https://api.eu.amazonalexa.com',
      },
    },
    request: Object.assign(
      { requestId: `amzn1.echo-api.request.${crypto.randomUUID()}`, timestamp: new Date().toISOString(), locale: 'de-DE' },
      request,
    ),
  };
  session.isNew = false;
  return envelope;
}

function speechOf(response) {
  const output = response.response && response.response.outputSpeech;
  if (!output) return '';
  return (output.ssml || output.text || '').replace(/<[^>]+>/g, '').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

async function main() {
  const config = getConfig();
  if (!config.anthropicApiKey) {
    console.error('ANTHROPIC_API_KEY fehlt (lambda/.env oder Umgebungsvariable).');
    process.exit(1);
  }
  const skill = createSkill({ config, store: new MemoryStore() });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'Du: ' });
  console.log('Claude im Terminal. Schreib, was du zu Alexa sagen würdest. /exit beendet.');
  rl.prompt();
  for await (const line of rl) {
    const text = line.trim();
    if (!text) {
      rl.prompt();
      continue;
    }
    if (text === '/exit') break;
    let request;
    if (text === '/start') request = { type: 'LaunchRequest' };
    else if (COMMANDS[text]) request = { type: 'IntentRequest', intent: { name: COMMANDS[text].intent, confirmationStatus: 'NONE', slots: {} } };
    else {
      request = {
        type: 'IntentRequest',
        intent: { name: 'ChatIntent', confirmationStatus: 'NONE', slots: { anfrage: { name: 'anfrage', value: text, confirmationStatus: 'NONE' } } },
      };
    }
    const started = Date.now();
    try {
      const response = await skill.invoke(buildEnvelope(request));
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`Alexa (${seconds} s): ${speechOf(response) || '(ohne Ansage)'}`);
      const card = response.response && response.response.card;
      if (card && card.type !== 'Simple') console.log(`  [Karte in der Alexa-App: ${card.type}]`);
      const directives = (response.response && response.response.directives) || [];
      for (const directive of directives) console.log(`  [Direktive: ${directive.type} ${directive.name || ''}]`);
      if (response.response && response.response.shouldEndSession !== false) {
        console.log('  [Sitzung beendet]');
        session = null;
      } else {
        session.attributes = response.sessionAttributes || {};
      }
    } catch (err) {
      console.error('Fehler:', err);
      session = null;
    }
    rl.prompt();
  }
  rl.close();
}

main();
