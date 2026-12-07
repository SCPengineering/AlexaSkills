'use strict';

const { APIError, APIUserAbortError } = require('@anthropic-ai/sdk');
const { splitSentences } = require('./speech');

// Modelle mit serverseitigem Fallback ("fallbacks": "default"): Lehnt das Modell eine Anfrage
// wegen seiner Sicherheitsklassifikatoren ab, beantwortet sie ein Ersatzmodell im selben Aufruf.
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// Werkzeuge, nach denen Claude nichts mehr sagen muss: Steht die Antwort schon fest, spart das
// einen zweiten Aufruf.
const TERMINAL_TOOLS = new Set(['gespraech_beenden']);

const FILLERS = ['Moment.', 'Einen Augenblick.', 'Sekunde.'];
const LATE_FILLERS = ['Einen Moment noch.', 'Gleich hab ich es.'];

let fastModeBlockedUntil = 0;

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function joinText(...parts) {
  return parts
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(' ');
}

function textOfBlocks(content) {
  return (content || [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

/**
 * Stelle, bis zu der gestreamter Text schon gesprochen werden darf: alle vollständigen Sätze
 * außer dem letzten. Der letzte bleibt für die finale Antwort, damit sie nie leer ist.
 */
function flushPoint(text) {
  const { sentences, rest } = splitSentences(text);
  if (sentences.length < 2) return 0;
  const last = sentences[sentences.length - 1];
  return Math.max(0, text.length - rest.length - last.length);
}

/** Vollständige Sätze eines abgebrochenen Textes. */
function completeSentences(text) {
  const { sentences } = splitSentences(`${text}`);
  return sentences.join(' ');
}

/**
 * Bereitet eine Antwort für den Rückweg vor. Nach einem Modellwechsel mitten in der Ausgabe
 * (serverseitiger Fallback) fallen vor dem letzten fallback-Block thinking-, tool_use- und
 * unvollständige Server-Tool-Blöcke weg; der fallback-Block selbst bleibt an seiner Stelle.
 */
function prepareAssistantContent(content) {
  let boundary = -1;
  content.forEach((block, index) => {
    if (block.type === 'fallback') boundary = index;
  });
  if (boundary < 0) return { content, toolUses: content.filter((block) => block.type === 'tool_use') };
  const pairedServerIds = new Set(
    content.filter((block) => block.tool_use_id && block.type !== 'tool_result').map((block) => block.tool_use_id),
  );
  const kept = content.filter((block, index) => {
    if (index >= boundary) return true;
    if (block.type === 'text' || block.type === 'fallback') return true;
    if (block.type === 'server_tool_use') return pairedServerIds.has(block.id);
    if (block.tool_use_id && block.type !== 'tool_result') return true;
    return false;
  });
  return { content: kept, toolUses: kept.filter((block) => block.type === 'tool_use') };
}

/** Füllsätze, wenn Alexa sonst zu lange schweigen würde. */
class Pacer {
  constructor({ speaker, config, startedAt, deadline }) {
    this.speaker = speaker;
    this.config = config;
    this.startedAt = startedAt;
    this.deadline = deadline;
    this.activity = 'thinking';
    this.toolPhrase = null;
    this.timers = [];
    this.stopped = false;
  }

  start() {
    if (!this.speaker.enabled) return;
    const first = this.startedAt + this.config.fillerAfterMs;
    const second = first + 2700;
    this.timers.push(setTimeout(() => this.filler(false), Math.max(0, first - Date.now())));
    if (second < this.deadline - 1000) {
      this.timers.push(setTimeout(() => this.filler(true), Math.max(0, second - Date.now())));
    }
  }

  setActivity(activity, toolPhrase = null) {
    this.activity = activity;
    if (activity === 'tools') this.toolPhrase = toolPhrase;
  }

  filler(late) {
    if (this.stopped || this.activity === 'answering') return;
    if (!late && this.speaker.hasSpoken) return;
    if (late && Date.now() - this.speaker.lastScheduledAt < 2000) return;
    if (late && !this.speaker.canSpeak(2)) return;
    let phrase;
    if (this.activity === 'tools' && this.toolPhrase && !late) phrase = this.toolPhrase;
    else phrase = pick(late ? LATE_FILLERS : FILLERS);
    this.speaker.say(phrase, { kind: 'filler' });
  }

  stop() {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
  }
}

/**
 * Ein Zug im Gespräch: Claude wird gestreamt aufgerufen, Werkzeuge laufen parallel, bis eine
 * Antwort steht. Alexa wartet nur etwa acht Sekunden; deshalb bricht der Zug an der Deadline ab
 * und liefert, was bis dahin fertig ist.
 */
class Conversation {
  constructor({ client, config, registry, log }) {
    this.client = client;
    this.config = config;
    this.registry = registry;
    this.log = log;
  }

  useFallbacks() {
    const setting = this.config.fallbacks;
    if (setting === 'off') return false;
    if (setting === 'on') return true;
    return FALLBACK_MODELS.has(this.config.model);
  }

  buildParams({ system, tools, messages, effort }) {
    const params = {
      model: this.config.model,
      max_tokens: this.config.maxTokens,
      system,
      tools,
      messages,
      // Automatisches Prompt-Caching für den wachsenden Gesprächsverlauf; der feste Teil des
      // Systemprompts hat zusätzlich einen eigenen Cache-Punkt.
      cache_control: { type: 'ephemeral' },
    };
    if (effort && effort !== 'off') params.output_config = { effort };
    if (this.config.speed === 'fast' && Date.now() > fastModeBlockedUntil) params.speed = 'fast';
    if (this.useFallbacks()) {
      params.fallbacks = 'default';
      params.betas = [FALLBACK_BETA];
    }
    return params;
  }

  /**
   * Ein gestreamter Aufruf. Ergebnis: { message } oder { aborted: true } bei Zeitablauf.
   * Ein zweiter Versuch (Fast Mode ausgelastet, abgebrochene Verbindung) startet nur, wenn vom
   * ersten noch nichts gesprochen wurde; onReset verwirft dann dessen Teiltext.
   */
  async streamOnce({ params, deadline, onText, onServerTool, canRetry, onReset }) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const options = params.speed === 'fast' ? { maxRetries: 0 } : {};
      const stream = this.client.beta.messages.stream(params, options);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        stream.abort();
      }, Math.max(1, deadline - Date.now()));
      stream.on('text', (delta) => {
        try {
          onText(delta);
        } catch (err) {
          this.log.error('Fehler beim Verarbeiten des Textstroms', err);
        }
      });
      stream.on('streamEvent', (event) => {
        if (event.type === 'content_block_start' && event.content_block && event.content_block.type === 'server_tool_use') {
          try {
            onServerTool(event.content_block.name);
          } catch (err) {
            this.log.error('Fehler bei der Ansage zur Websuche', err);
          }
        }
      });
      try {
        const message = await stream.finalMessage();
        return { message };
      } catch (err) {
        if (timedOut || err instanceof APIUserAbortError) return { aborted: true };
        const retryable = attempt === 0 && canRetry() && deadline - Date.now() > this.config.minClaudeCallMs;
        if (retryable && params.speed === 'fast' && err instanceof APIError && err.status === 429) {
          // Fast Mode hat eigene Limits; dann ohne ihn weiter.
          fastModeBlockedUntil = Date.now() + 5 * 60 * 1000;
          delete params.speed;
          this.log.warn('Fast Mode ausgelastet, nutze normale Geschwindigkeit');
          onReset();
          continue;
        }
        if (retryable && !(err instanceof APIError)) {
          // Unlesbare Werkzeugeingabe oder abgebrochene Verbindung: einmal neu versuchen.
          this.log.warn(`Stream-Fehler, neuer Versuch: ${err.message}`);
          onReset();
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    return { aborted: true };
  }

  /**
   * @returns {Promise<object>} Ergebnis mit status:
   *   'done'       text ist die (restliche) Antwort
   *   'timeout'    Zeit abgelaufen; text enthält ggf. fertige Sätze, messages den Stand
   *   'permission' Alexa soll per Stimme um eine Berechtigung bitten (scope, toolUses, results)
   *   'refusal'    Claude hat abgelehnt
   * messages enthält immer den vollständigen Verlauf inklusive dieses Zuges.
   */
  async run({ system, tools, messages: initialMessages, ctx, speaker, effort, startedAt, deadline }) {
    const messages = initialMessages.slice();
    const pacer = new Pacer({ speaker, config: this.config, startedAt, deadline });
    pacer.start();
    let carry = ''; // Text früherer Durchgänge, der noch nicht gesprochen wurde
    let rounds = 0;
    try {
      for (;;) {
        if (rounds >= this.config.maxToolRounds) {
          return { status: 'done', text: joinText(carry, 'Das wird mir gerade zu verschachtelt. Frag mich bitte Schritt für Schritt.'), messages };
        }
        if (deadline - Date.now() < this.config.minClaudeCallMs) {
          return { status: 'timeout', text: carry, messages: this.withText(messages, carry), partial: Boolean(carry) };
        }
        rounds += 1;
        pacer.setActivity('thinking');

        const round = { text: '', spokenUpTo: 0 };
        const params = this.buildParams({ system, tools, messages, effort });
        const outcome = await this.streamOnce({
          params,
          deadline,
          onText: (delta) => {
            round.text += delta;
            pacer.setActivity('answering');
            if (!speaker.enabled || Date.now() - startedAt < this.config.speakAsYouGoAfterMs) return;
            const pending = round.text.slice(round.spokenUpTo);
            const cut = flushPoint(pending);
            if (cut > 0 && speaker.say(joinText(carry, pending.slice(0, cut)), { kind: 'answer' })) {
              round.spokenUpTo += cut;
              carry = '';
            }
          },
          onServerTool: (name) => {
            // Websuche läuft bei Anthropic: Text davor gleich sprechen, sonst kurz ansagen.
            const pending = joinText(carry, round.text.slice(round.spokenUpTo));
            if (pending && speaker.say(pending, { kind: 'answer' })) {
              round.spokenUpTo = round.text.length;
              carry = '';
            }
            const phrase = this.registry.phraseFor([name]);
            pacer.setActivity('tools', phrase);
            if (phrase && !speaker.hasSpoken && Date.now() - startedAt > this.config.fillerAfterMs - 800) {
              speaker.say(phrase, { kind: 'filler' });
            }
          },
          canRetry: () => round.spokenUpTo === 0,
          onReset: () => {
            round.text = '';
          },
        });

        if (outcome.aborted) {
          // Zeit ist um. Fertige Sätze retten, der Rest kommt mit "weiter".
          const roundRest = completeSentences(`${round.text.slice(round.spokenUpTo)} `);
          const salvaged = joinText(carry, roundRest);
          const heardThisRound = joinText(round.text.slice(0, round.spokenUpTo), roundRest);
          return {
            status: 'timeout',
            text: salvaged,
            messages: this.withText(messages, heardThisRound),
            partial: Boolean(salvaged || round.spokenUpTo),
          };
        }

        const message = outcome.message;
        const stop = message.stop_reason;
        if (stop === 'refusal') {
          this.log.warn(`Claude hat abgelehnt (${message.stop_details ? message.stop_details.category : 'ohne Kategorie'})`);
          return { status: 'refusal', text: 'Dabei kann ich dir leider nicht helfen.', messages: this.withText(messages, 'Dabei kann ich dir leider nicht helfen.') };
        }

        // Falls der Text nicht gestreamt kam (z. B. nach einem Fallback ohne Deltas), aus der Nachricht nehmen.
        const finalText = textOfBlocks(message.content);
        if (!round.text && finalText) round.text = finalText;
        const { content, toolUses } = prepareAssistantContent(message.content);

        if (stop === 'pause_turn') {
          messages.push({ role: 'assistant', content });
          carry = joinText(carry, round.text.slice(round.spokenUpTo));
          continue;
        }

        if (toolUses.length && stop === 'tool_use') {
          messages.push({ role: 'assistant', content });
          const unspoken = joinText(carry, round.text.slice(round.spokenUpTo));

          // Nur "Gespräch beenden" und die Antwort steht schon: fertig ohne weiteren Aufruf.
          if (unspoken && toolUses.every((toolUse) => TERMINAL_TOOLS.has(toolUse.name))) {
            await Promise.all(toolUses.map((toolUse) => this.registry.execute(toolUse, ctx)));
            return { status: 'done', text: unspoken, messages };
          }

          // Was Claude vor dem Werkzeug sagt ("Ich schaue nach."), gleich sprechen.
          if (unspoken) {
            if (speaker.say(unspoken, { kind: 'answer' })) carry = '';
            else carry = unspoken;
          }
          const phrase = this.registry.phraseFor(toolUses.map((toolUse) => toolUse.name));
          pacer.setActivity('tools', phrase);
          if (!unspoken && phrase && !speaker.hasSpoken && Date.now() - startedAt > this.config.fillerAfterMs - 800) {
            speaker.say(phrase, { kind: 'filler' });
          }

          const executions = await Promise.all(toolUses.map((toolUse) => this.registry.execute(toolUse, ctx)));
          const needsPermission = executions.find((execution) => execution.permission);
          if (needsPermission) {
            return {
              status: 'permission',
              scope: needsPermission.permission,
              toolUses: toolUses.map((toolUse) => ({ id: toolUse.id, name: toolUse.name, input: toolUse.input })),
              results: executions.map((execution) => execution.result || null),
              text: carry,
              messages,
            };
          }
          messages.push({ role: 'user', content: executions.map((execution) => execution.result) });
          continue;
        }

        // Antwort fertig (end_turn, max_tokens oder abgeschnittene Werkzeugaufrufe).
        const answer = joinText(carry, round.text.slice(round.spokenUpTo));
        if (stop === 'max_tokens' && toolUses.length) {
          // Abgeschnittene Werkzeugeingaben nie ausführen.
          const text = answer || 'Das ist mir gerade zu lang geraten. Frag mich bitte etwas genauer.';
          return { status: 'done', text, messages: this.withText(messages, round.text || text) };
        }
        messages.push({ role: 'assistant', content });
        return { status: 'done', text: answer, messages };
      }
    } finally {
      pacer.stop();
    }
  }

  /** Hängt gesagten Text als Antwort an (für Abbrüche), damit der Verlauf stimmt. */
  withText(messages, text) {
    if (!text || !text.trim()) return messages;
    return messages.concat([{ role: 'assistant', content: [{ type: 'text', text: text.trim() }] }]);
  }
}

module.exports = { Conversation, FALLBACK_MODELS, flushPoint, prepareAssistantContent };
