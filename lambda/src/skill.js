'use strict';

const Alexa = require('ask-sdk-core');
const { Anthropic, APIError } = require('@anthropic-ai/sdk');

const { getConfig } = require('./config');
const { HttpClient } = require('./http');
const { AlexaApi, SCOPES } = require('./alexa-api');
const { GoogleApi } = require('./google-api');
const { WeatherApi } = require('./weather-api');
const { createStore } = require('./store');
const { StateManager, sanitizeHistory } = require('./state');
const { ToolRegistry } = require('./tools');
const { ProgressiveSpeaker } = require('./voice');
const { Conversation } = require('./conversation');
const { buildProfileBlock, buildStaticPrompt, buildSystem, userTurnText } = require('./prompt');
const { cleanForSpeech, escapeSsml, limitLength, splitSentences } = require('./speech');
const { getUserCache, knownLocationName, resolveHomeLocation, resolveName, resolveTimeZone } = require('./context');
const { briefingContext, collectBriefingData } = require('./briefing');
const { SmartHome } = require('./smarthome');
const { HelperClient, findJob, openJobLines, pruneJobs, runJob } = require('./jobs');
const { buildReminderRequest } = require('./tools/reminders');
const { isValidTimeZone } = require('./time');
const { AccountLinkRequiredError } = require('./errors');

const CARD_TITLE = 'Claude';
const MAX_SPEECH_CHARS = 6000;
const CONTINUE_TEXT =
  '(Deine letzte Antwort wurde unterbrochen, weil Alexa nur wenige Sekunden wartet. Der Nutzer möchte, dass du weitermachst. ' +
  'Mach genau da weiter, wo du aufgehört hast, ohne zu wiederholen. Das ist keine Zustimmung zu etwas, worum du gebeten hast.)';
const HELP_TEXT =
  'Du kannst mit mir reden wie mit einem Menschen. Frag mich zum Beispiel: Was steht heute in meinem Kalender? ' +
  'Welche Mails sind heute gekommen? Weck mich werktags um halb sieben. Wie wird das Wetter morgen? ' +
  'Oder sag: Guten Morgen, dann bekommst du dein Briefing. Wenn du fertig bist, sag einfach Stopp. Was möchtest du wissen?';
const HELP_TEXT_SMART_HOME =
  'Du kannst mit mir reden wie mit einem Menschen. Frag mich zum Beispiel: Was steht heute in meinem Kalender? ' +
  'Welche Mails sind heute gekommen? Mach das Licht im Wohnzimmer an. Schalte die Stehlampe werktags um halb sieben ein. ' +
  'Wie viel Strom hat die Waschmaschine heute gebraucht? Oder sag: Guten Morgen, dann bekommst du dein Briefing. ' +
  'Wenn du fertig bist, sag einfach Stopp. Was möchtest du wissen?';

function createLogger(config) {
  return {
    debug: (...args) => {
      if (config.debug) console.log(...args);
    },
    info: (...args) => console.log(...args),
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
  };
}

function joinText(...parts) {
  return parts
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(' ');
}

function endsWithQuestion(text) {
  return /\?["“”»«)]*\s*$/.test(text || '');
}

function lastSentence(text) {
  const { sentences, rest } = splitSentences(`${text} `);
  const all = sentences.concat(rest.trim() ? [rest.trim()] : []);
  return all.length ? all[all.length - 1] : text;
}

/** Wie lange die Anfrage schon unterwegs ist (Alexa-Zeitstempel hat Sekundengenauigkeit). */
function estimateLatency(timestamp, now) {
  const sent = Date.parse(timestamp || '');
  if (!Number.isFinite(sent)) return 300;
  return Math.min(1500, Math.max(0, now - sent));
}

function askForDirective(scope) {
  return {
    type: 'Connections.SendRequest',
    name: 'AskFor',
    payload: {
      '@type': 'AskForPermissionsConsentRequest',
      '@version': '2',
      permissionScopes: [{ permissionScope: scope, consentLevel: 'ACCOUNT' }],
    },
    token: '',
  };
}

/**
 * Einrichtungsfehler, die die API mit Status 400 meldet. Sie liegen nicht am
 * Gesprächsverlauf, deshalb bleibt der Verlauf in diesen Fällen erhalten.
 */
function setupProblem(err) {
  if (err.status !== 400) return null;
  const body = err.error && err.error.error;
  const message = String((body && body.message) || err.message || '');
  if (/credit balance/i.test(message)) {
    return 'Das Guthaben in der Claude Console ist aufgebraucht. Lade es dort unter Billing auf, dann geht es weiter.';
  }
  if (/anthropic-workspace-id/i.test(message)) {
    return 'Der API-Schlüssel gilt für die ganze Organisation. Erstell in der Claude Console einen Schlüssel für einen Workspace und trag ihn in der Lambda-Funktion als ANTHROPIC_API_KEY ein.';
  }
  return null;
}

/**
 * Zeit für einen Hintergrundauftrag (Strombericht nach einer Skill-Nachricht). Ohne feste
 * Einstellung richtet sie sich nach dem Zeitlimit der Lambda-Funktion: Bei 30 Sekunden bleiben
 * rund 28 Sekunden für Messwerte und Mailversand.
 */
function jobBudgetMs(config, handlerInput) {
  if (config.jobBudgetMs > 0) return config.jobBudgetMs;
  const context = handlerInput && handlerInput.context;
  if (context && typeof context.getRemainingTimeInMillis === 'function') {
    const remaining = Number(context.getRemainingTimeInMillis());
    if (Number.isFinite(remaining) && remaining > 2500) return Math.min(remaining - 500, 120000);
  }
  return 6500;
}

function describeApiError(err) {
  const status = err.status;
  const setup = setupProblem(err);
  if (setup) return setup;
  if (status === 401) return 'Der API-Schlüssel für Claude wird nicht angenommen. Bitte prüf ANTHROPIC_API_KEY in den Umgebungsvariablen der Lambda-Funktion.';
  if (status === 403) return 'Claude lehnt den Zugriff ab. Bitte prüf Schlüssel und Guthaben in der Claude Console.';
  if (status === 429) return 'Claude ist gerade am Limit. Versuch es bitte in einer Minute noch mal.';
  if (status === 529 || status === 503 || status >= 500) return 'Claude ist gerade überlastet. Versuch es bitte gleich noch mal.';
  if (status === 400) return 'Da ist etwas schiefgelaufen. Ich habe unser Gespräch zurückgesetzt, versuch es bitte noch mal.';
  return 'Da ist etwas schiefgelaufen. Versuch es bitte gleich noch mal.';
}

/**
 * Baut den Skill. Alle Abhängigkeiten lassen sich für Tests und das Terminal-Skript ersetzen.
 */
function createSkill(deps = {}) {
  const config = deps.config || getConfig();
  const log = deps.log || createLogger(config);
  const http = deps.http || new HttpClient({ fetchImpl: deps.fetch });
  const store = deps.store !== undefined ? deps.store : createStore(config, log);
  const registry = deps.registry || new ToolRegistry(config);
  const weather = new WeatherApi({ http });
  const smartHome = deps.smartHome || new SmartHome({ config, http, log });
  const helper = deps.helper || new HelperClient({ http, url: config.helperUrl, secret: config.helperSecret });
  // Fester Teil des Systemprompts, passend zu den eingerichteten Diensten.
  const staticPrompt = buildStaticPrompt({
    smartHome: smartHome.configured,
    alexaCommands: Boolean(smartHome.adapter('ha')),
  });
  let client = deps.client || null;

  function getClient() {
    if (!client && config.anthropicApiKey) {
      client = new Anthropic({ apiKey: config.anthropicApiKey, maxRetries: 1, timeout: 20000 });
    }
    return client;
  }

  /** Gemeinsame Vorbereitung jeder Anfrage: Zeitbudget, APIs, Zustand, Zeitzone, Name. */
  async function prepare(handlerInput) {
    const startedAt = Date.now();
    const envelope = handlerInput.requestEnvelope;
    const request = envelope.request;
    const system = (envelope.context && envelope.context.System) || {};
    const user = system.user || (envelope.session && envelope.session.user) || {};
    const deadline = startedAt + config.responseBudgetMs - estimateLatency(request.timestamp, startedAt);
    const alexa = AlexaApi.fromRequestEnvelope(envelope, http);
    const google = new GoogleApi({ http, accessToken: user.accessToken });
    const state = new StateManager({ store, attributesManager: handlerInput.attributesManager, userId: user.userId, config, log });
    await state.load();
    const now = Date.now();
    const [timeZone, name] = await Promise.all([
      resolveTimeZone({ config, profile: state.profile, alexa, now, log }),
      resolveName({ config, profile: state.profile, alexa, now, log }),
    ]);
    const session = state.sessionAttributes() || {};
    return { handlerInput, envelope, request, startedAt, deadline, alexa, google, state, timeZone, name, userId: user.userId, session };
  }

  /** Kontext für die Werkzeuge. */
  function toolContext(t, { turn, canAsk = true }) {
    const { state } = t;
    return {
      config,
      timeZone: t.timeZone,
      now: new Date(),
      locale: t.request.locale || 'de-DE',
      google: t.google,
      alexa: t.alexa,
      weather,
      smartHome,
      helper,
      userId: t.userId,
      state: { turn, drafts: state.convo.drafts || (state.convo.drafts = {}) },
      cache: getUserCache(t.userId),
      profile: state.profile,
      hasPersistentStore: state.persistent,
      markProfileChanged: () => {},
      resolveHomeLocation: () => resolveHomeLocation({ config, profile: state.profile, alexa: t.alexa, weather, now: Date.now() }),
      flags: { endSession: false, linkAccount: false, permissionScopes: new Set() },
      deadline: t.deadline,
      log,
      canAskForPermission: (scope) => {
        if (!canAsk || !t.alexa.token) return false;
        const askedAt = (state.convo.askedScopes || {})[scope] || 0;
        return Date.now() - askedAt > 10 * 60 * 1000;
      },
    };
  }

  function sessionMode(t) {
    return t.session.mode === 'launch' ? 'launch' : 'oneshot';
  }

  function shouldEndSession({ mode, text, flags, status }) {
    if (flags.endSession) return true;
    if (status === 'timeout') return false;
    if (config.keepSessionOpen === 'always') return false;
    if (config.keepSessionOpen === 'never') return !endsWithQuestion(text);
    return mode !== 'launch' && !endsWithQuestion(text);
  }

  /** Antwort mit Karten bauen. */
  function respond(t, { speech, endSession, reprompt, cardText, flags }) {
    const rb = t.handlerInput.responseBuilder;
    if (speech) rb.speak(escapeSsml(speech));
    if (flags && flags.linkAccount) {
      rb.withLinkAccountCard();
    } else if (flags && flags.permissionScopes && flags.permissionScopes.size) {
      rb.withAskForPermissionsConsentCard([...flags.permissionScopes]);
    } else if (cardText) {
      rb.withSimpleCard(CARD_TITLE, limitLength(cardText, 2500));
    }
    if (endSession) {
      rb.withShouldEndSession(true);
    } else {
      rb.reprompt(escapeSsml(reprompt || config.repromptText));
    }
    return rb.getResponse();
  }

  /** Antwort aus dem Ergebnis eines Zuges. */
  async function finishTurn(t, result, { speaker, ctx, profileText, city, effort, mode, turn, userText }) {
    const { state } = t;
    if (result.status === 'permission') {
      state.convo.pending = {
        messages: result.messages,
        toolUses: result.toolUses,
        results: result.results,
        scope: result.scope,
        profileText,
        city,
        effort,
        turn,
        mode,
        createdAt: Date.now(),
      };
      state.convo.askedScopes = Object.assign({}, state.convo.askedScopes, { [result.scope]: Date.now() });
      state.setHistory(result.messages);
      await speaker.flush(Math.max(100, t.deadline + 300 - Date.now()));
      await state.save(t.deadline + 700 - Date.now());
      // Alexa fragt jetzt selbst nach der Berechtigung; danach kommt Connections.Response.
      return t.handlerInput.responseBuilder.addDirective(askForDirective(result.scope)).getResponse();
    }

    const unsent = await speaker.flush(Math.max(150, t.deadline + 300 - Date.now()));
    log.info(`Zug ${turn}: ${result.status} nach ${Date.now() - t.startedAt} ms`);
    let text = joinText(unsent, result.text);
    if (result.status === 'timeout') {
      text = result.partial || unsent
        ? joinText(text, 'Soll ich weitermachen?')
        : 'Dafür brauche ich etwas länger, als Alexa wartet. Soll ich weitermachen?';
      state.convo.continuation = true;
    } else {
      state.convo.continuation = false;
    }
    let speech = limitLength(cleanForSpeech(text), MAX_SPEECH_CHARS);
    if (!speech) speech = ctx.flags.endSession ? 'Bis bald!' : 'Okay.';
    const heard = joinText(speaker.deliveredAnswer, speech);
    log.debug(`Antwort: ${heard}`);
    state.convo.lastAnswer = heard;
    state.convo.pending = null;
    state.setHistory(result.messages);
    const endSession = shouldEndSession({ mode, text: speech, flags: ctx.flags, status: result.status });
    await state.save(t.deadline + 700 - Date.now());
    return respond(t, {
      speech,
      endSession,
      reprompt: endsWithQuestion(speech) ? lastSentence(speech) : config.repromptText,
      cardText: userText ? `Du: ${userText}\n\nClaude: ${heard}` : heard,
      flags: ctx.flags,
    });
  }

  async function handleApiFailure(t, err) {
    if (err instanceof APIError) {
      log.error(`Claude-API-Fehler ${err.status}: ${err.message}`);
      if (err.status === 400 && !setupProblem(err)) {
        // Ein kaputter Verlauf soll nicht jeden weiteren Zug blockieren.
        t.state.resetConversation();
        await t.state.save();
      }
      return respond(t, { speech: describeApiError(err), endSession: true });
    }
    throw err;
  }

  /**
   * Ein normaler Zug: Nutzertext an Claude, Antwort sprechen.
   * options.continuation: Fortsetzung nach Zeitablauf (zählt nicht als neuer Zug).
   * options.extraText: zusätzlicher Text in der Nutzernachricht (Briefing-Daten).
   * options.flags: Hinweise aus einem Vorabruf (Google-Verknüpfung, fehlende Freigaben).
   */
  async function runChat(handlerInput, userText, options = {}) {
    const t = options.prepared || (await prepare(handlerInput));
    const { state } = t;
    const anthropic = getClient();
    if (!anthropic) {
      return respond(t, {
        speech: 'Mir fehlt noch der API-Schlüssel für Claude. Trag ihn in der Lambda-Funktion unter Umgebungsvariablen als ANTHROPIC_API_KEY ein.',
        endSession: true,
      });
    }
    const mode = sessionMode(t);
    log.debug(`Nutzer: ${userText}`);
    state.convo.pending = null;
    const turn = options.continuation ? state.convo.turn || 0 : state.nextTurn();
    state.convo.continuation = false;
    const ctx = toolContext(t, { turn });
    if (options.flags) {
      ctx.flags.linkAccount = options.flags.linkAccount;
      for (const scope of options.flags.permissionScopes) ctx.flags.permissionScopes.add(scope);
    }
    const city = knownLocationName(config, state.profile);
    pruneJobs(state.profile, Date.now());
    const profileText = buildProfileBlock({
      name: t.name,
      locationName: city,
      timeZone: t.timeZone,
      facts: state.profile.facts,
      jobs: openJobLines(state.profile, t.timeZone, Date.now()),
    });
    const system = buildSystem(profileText, staticPrompt);
    const tools = registry.definitions({ city });
    const effort = options.effort || config.effort;
    const content = userTurnText(options.extraText ? `${userText}\n\n${options.extraText}` : userText, ctx.now, t.timeZone);
    const messages = sanitizeHistory(state.convo.history.concat([{ role: 'user', content: [{ type: 'text', text: content }] }]), {
      maxTurns: config.historyMaxTurns + 1,
    });
    const speaker = new ProgressiveSpeaker({ alexa: t.alexa, enabled: config.progressiveResponses, log, deadline: t.deadline });
    const conversation = new Conversation({ client: anthropic, config, registry, log });
    let result;
    try {
      result = await conversation.run({ system, tools, messages, ctx, speaker, effort, startedAt: t.startedAt, deadline: t.deadline });
    } catch (err) {
      await speaker.flush(200);
      return handleApiFailure(t, err);
    }
    return finishTurn(t, result, { speaker, ctx, profileText, city, effort, mode, turn, userText: options.cardText || userText });
  }

  async function runBriefing(handlerInput) {
    const t = await prepare(handlerInput);
    if (!getClient()) return runChat(handlerInput, '', { prepared: t });
    const ctx = toolContext(t, { turn: t.state.convo.turn || 0 });
    const data = await collectBriefingData(registry, ctx);
    return runChat(handlerInput, 'Gib mir mein Briefing für heute.', {
      prepared: t,
      extraText: briefingContext(data),
      effort: config.briefingEffort,
      cardText: 'Briefing',
      // Hinweise aus dem Vorabruf (Google-Verknüpfung, Freigaben) für die Karte übernehmen.
      flags: ctx.flags,
    });
  }

  async function resumeAfterPermission(handlerInput) {
    const t = await prepare(handlerInput);
    const { state } = t;
    const pending = state.convo.pending;
    const anthropic = getClient();
    if (!pending || !anthropic || Date.now() - (pending.createdAt || 0) > 10 * 60 * 1000) {
      state.convo.pending = null;
      await state.save();
      return respond(t, { speech: 'Danke! Was kann ich für dich tun?', endSession: false });
    }
    const payload = t.request.payload || {};
    const accepted = payload.status === 'ACCEPTED';
    const ctx = toolContext(t, { turn: pending.turn, canAsk: false });
    const results = await Promise.all(
      pending.toolUses.map(async (toolUse, index) => {
        if (pending.results[index]) return pending.results[index];
        if (accepted) {
          const execution = await registry.execute(toolUse, ctx);
          if (execution.result) return execution.result;
        }
        return {
          type: 'tool_result',
          tool_use_id: toolUse.id,
          is_error: true,
          content:
            'Der Nutzer hat die Berechtigung nicht erteilt. Sag kurz, dass es ohne Freigabe nicht geht und dass er sie in der Alexa-App unter Skills, Claude, Berechtigungen erteilen kann.',
        };
      }),
    );
    const messages = pending.messages.concat([{ role: 'user', content: results }]);
    state.convo.pending = null;
    const speaker = new ProgressiveSpeaker({ alexa: t.alexa, enabled: config.progressiveResponses, log, deadline: t.deadline });
    const conversation = new Conversation({ client: anthropic, config, registry, log });
    let result;
    try {
      result = await conversation.run({
        system: buildSystem(pending.profileText, staticPrompt),
        tools: registry.definitions({ city: pending.city }),
        messages,
        ctx,
        speaker,
        effort: pending.effort,
        startedAt: t.startedAt,
        deadline: t.deadline,
      });
    } catch (err) {
      await speaker.flush(200);
      return handleApiFailure(t, err);
    }
    if (result.status === 'permission') {
      // Nicht noch einmal fragen; als Fehler an Claude zurückgeben wäre ein weiterer Aufruf.
      result = { status: 'done', text: 'Ohne die Freigabe kann ich das leider nicht erledigen.', messages: result.messages };
    }
    return finishTurn(t, result, {
      speaker,
      ctx,
      profileText: pending.profileText,
      city: pending.city,
      effort: pending.effort,
      mode: pending.mode,
      turn: pending.turn,
      userText: '',
    });
  }

  /** Kurze Fehlermeldung für den Auftrag; Claude erzählt sie beim nächsten Gespräch. */
  function jobErrorText(err) {
    if (err instanceof AccountLinkRequiredError) return 'Google-Konto nicht verknüpft';
    return String(err && err.message ? err.message : err).slice(0, 200);
  }

  /**
   * Hintergrundauftrag: Der Helfer weckt den Skill über Alexas Skill Messaging, wenn eine
   * Strommessung zu Ende ist. Es gibt dabei kein Gespräch und keine Sprachausgabe.
   */
  async function handleSkillMessage(handlerInput) {
    const startedAt = Date.now();
    const envelope = handlerInput.requestEnvelope;
    const message = (envelope.request && envelope.request.message) || {};
    const system = (envelope.context && envelope.context.System) || {};
    const user = system.user || {};
    const empty = () => handlerInput.responseBuilder.getResponse();
    const jobId = typeof message.jobId === 'string' ? message.jobId : '';
    if (!jobId || !user.userId) {
      log.warn('Skill-Nachricht ohne Auftrag erhalten');
      return empty();
    }
    const state = new StateManager({ store, attributesManager: null, userId: user.userId, config, log });
    await state.load();
    const job = findJob(state.profile, jobId);
    if (!job || job.status !== 'geplant') {
      log.info(`Auftrag ${jobId}: nichts zu tun (${job ? job.status : 'unbekannt'})`);
      return empty();
    }
    if (startedAt < job.bis) {
      // Zu früh geweckt: Die Messung läuft noch. Claude verschickt sie dann im nächsten Gespräch.
      log.warn(`Auftrag ${jobId}: Messung läuft noch, Nachricht zu früh`);
      return empty();
    }
    const timeZone = isValidTimeZone(state.profile.timeZone) ? state.profile.timeZone : config.timeZone;
    const ctx = {
      config,
      log,
      smartHome,
      timeZone,
      now: new Date(),
      google: new GoogleApi({ http, accessToken: user.accessToken }),
      profile: state.profile,
      // Etwas Zeit zum Speichern übrig lassen.
      deadline: startedAt + jobBudgetMs(config, handlerInput) - 1500,
    };
    let outcome;
    try {
      await runJob(job, ctx);
      outcome = { status: 'gesendet', an: job.an, erledigt: job.erledigt };
      log.info(`Auftrag ${jobId}: Strombericht verschickt nach ${Date.now() - startedAt} ms`);
    } catch (err) {
      outcome = { status: 'fehler', fehler: jobErrorText(err), erledigt: Date.now() };
      log.warn(`Auftrag ${jobId} fehlgeschlagen: ${err.message}`);
      // Ohne Erinnerung erfährt der Nutzer sonst nichts davon.
      if (job.versand === 'automatisch') {
        const alexa = AlexaApi.fromRequestEnvelope(envelope, http);
        const reminder = buildReminderRequest(
          { text: `Die Strommessung für ${job.name} konnte ich nicht verschicken. Frag Claude nach der Messung.`, in_minuten: 1 },
          { timeZone, now: new Date(), locale: 'de-DE' },
        );
        await alexa.createReminder(reminder).catch((e) => log.debug(`Keine Erinnerung möglich: ${e.message}`));
      }
    }
    // Frisch laden und nur den Auftrag ändern, damit ein gleichzeitiges Gespräch nichts verliert.
    const fresh = new StateManager({ store, attributesManager: null, userId: user.userId, config, log });
    await fresh.load();
    const target = fresh.persistent ? fresh : state;
    Object.assign(findJob(target.profile, jobId) || job, outcome);
    if (!target.profile.email && state.profile.email) target.profile.email = state.profile.email;
    pruneJobs(target.profile, Date.now());
    await target.saveProfile(1500);
    return empty();
  }

  // ---------------------------------------------------------------- Handler

  const LaunchRequestHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === 'LaunchRequest',
    async handle(input) {
      const t = await prepare(input);
      t.state.setSessionAttributes(Object.assign({}, t.state.sessionAttributes() || {}, { mode: 'launch' }));
      t.session.mode = 'launch';
      await t.state.save();
      const greeting = t.name ? `Hallo ${t.name}! Was kann ich für dich tun?` : 'Hallo! Was kann ich für dich tun?';
      return respond(t, { speech: greeting, endSession: false, reprompt: 'Was möchtest du wissen?' });
    },
  };

  const ChatIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === 'ChatIntent',
    async handle(input) {
      const text = (Alexa.getSlotValue(input.requestEnvelope, 'anfrage') || '').trim();
      if (!text) {
        return input.responseBuilder
          .speak('Das habe ich nicht verstanden. Sag es bitte noch einmal.')
          .reprompt('Was möchtest du wissen?')
          .getResponse();
      }
      return runChat(input, text);
    },
  };

  const BriefingIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === 'BriefingIntent',
    handle: (input) => runBriefing(input),
  };

  /** "Weiter" und "Ja": setzen eine unterbrochene Antwort fort, sonst gehen sie normal an Claude. */
  function continuationHandler(intentName, fallbackText) {
    return {
      canHandle: (input) =>
        Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === intentName,
      async handle(input) {
        const t = await prepare(input);
        if (t.state.convo.continuation) {
          return runChat(input, CONTINUE_TEXT, { prepared: t, continuation: true, cardText: 'Weiter' });
        }
        return runChat(input, fallbackText, { prepared: t });
      },
    };
  }

  const NoIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === 'AMAZON.NoIntent',
    async handle(input) {
      const t = await prepare(input);
      if (t.state.convo.continuation) {
        t.state.convo.continuation = false;
        await t.state.save();
        const mode = sessionMode(t);
        return respond(t, { speech: 'Alles klar.', endSession: mode !== 'launch' });
      }
      return runChat(input, 'Nein.', { prepared: t });
    },
  };

  const NewConversationIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' &&
      Alexa.getIntentName(input.requestEnvelope) === 'NeuesGespraechIntent',
    async handle(input) {
      const t = await prepare(input);
      t.state.resetConversation();
      await t.state.save();
      return respond(t, { speech: 'Okay, wir fangen neu an. Was möchtest du wissen?', endSession: false });
    },
  };

  const RepeatIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === 'AMAZON.RepeatIntent',
    async handle(input) {
      const t = await prepare(input);
      const last = t.state.convo.lastAnswer;
      const speech = last || 'Ich habe noch nichts gesagt, was ich wiederholen könnte. Was möchtest du wissen?';
      return respond(t, { speech: limitLength(speech, MAX_SPEECH_CHARS), endSession: false });
    },
  };

  const HelpIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(input.requestEnvelope) === 'AMAZON.HelpIntent',
    handle: (input) =>
      input.responseBuilder
        .speak(smartHome.configured ? HELP_TEXT_SMART_HOME : HELP_TEXT)
        .reprompt('Was möchtest du wissen?')
        .getResponse(),
  };

  const StopIntentHandler = {
    canHandle: (input) =>
      Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest' &&
      ['AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NavigateHomeIntent'].includes(Alexa.getIntentName(input.requestEnvelope)),
    handle: (input) => input.responseBuilder.speak('Bis später!').withShouldEndSession(true).getResponse(),
  };

  const PermissionResponseHandler = {
    canHandle: (input) => {
      const request = input.requestEnvelope.request;
      return request.type === 'Connections.Response' && request.name === 'AskFor';
    },
    handle: (input) => resumeAfterPermission(input),
  };

  /** Andere Intents (falls das Sprachmodell erweitert wird) gehen als Text an Claude. */
  const OtherIntentHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === 'IntentRequest',
    handle(input) {
      const intent = input.requestEnvelope.request.intent || {};
      const slots = Object.values(intent.slots || {})
        .map((slot) => slot.value)
        .filter(Boolean);
      if (!slots.length) {
        return input.responseBuilder.speak('Wie bitte?').reprompt('Was möchtest du wissen?').getResponse();
      }
      return runChat(input, slots.join(' '));
    },
  };

  const SkillMessageHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === 'Messaging.MessageReceived',
    handle: (input) => handleSkillMessage(input),
  };

  const SessionEndedRequestHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === 'SessionEndedRequest',
    handle(input) {
      const reason = input.requestEnvelope.request.reason;
      if (reason === 'ERROR') log.warn('Sitzung mit Fehler beendet', JSON.stringify(input.requestEnvelope.request.error || {}));
      return input.responseBuilder.getResponse();
    },
  };

  const SystemExceptionHandler = {
    canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === 'System.ExceptionEncountered',
    handle(input) {
      log.warn('Alexa meldet einen Fehler', JSON.stringify(input.requestEnvelope.request.error || {}));
      return input.responseBuilder.getResponse();
    },
  };

  const ErrorHandler = {
    canHandle: () => true,
    handle(input, error) {
      log.error('Unerwarteter Fehler', error);
      return input.responseBuilder
        .speak('Entschuldige, da ist etwas schiefgelaufen. Versuch es bitte gleich noch mal.')
        .withShouldEndSession(true)
        .getResponse();
    },
  };

  const builder = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      LaunchRequestHandler,
      ChatIntentHandler,
      BriefingIntentHandler,
      continuationHandler('WeiterIntent', 'Weiter.'),
      continuationHandler('AMAZON.YesIntent', 'Ja.'),
      NoIntentHandler,
      NewConversationIntentHandler,
      RepeatIntentHandler,
      HelpIntentHandler,
      StopIntentHandler,
      PermissionResponseHandler,
      SkillMessageHandler,
      OtherIntentHandler,
      SessionEndedRequestHandler,
      SystemExceptionHandler,
    )
    .addErrorHandlers(ErrorHandler)
    .withCustomUserAgent('claude-alexa-skill/1.0');
  if (config.skillId) builder.withSkillId(config.skillId);
  return builder.create();
}

module.exports = { SCOPES, createSkill, endsWithQuestion, estimateLatency, jobBudgetMs };
