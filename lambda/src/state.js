'use strict';

// Zustand pro Alexa-Nutzer: Profil (gemerkte Fakten, Ort, Zeitzone) und das laufende Gespräch
// (Verlauf, Mail-Entwürfe, offene Rückfragen). Mit DynamoDB überdauert beides die Sitzung,
// ohne Datenbank nur die laufende Alexa-Sitzung.

const TOOL_RESULT_CHARS = 3000;
// Alexa-Antworten dürfen samt Sitzungsattributen höchstens 24 KB groß sein.
const SESSION_HISTORY_CHARS = 6000;
const SESSION_PENDING_CHARS = 8000;

function emptyProfile() {
  return { facts: [] };
}

function emptyConvo() {
  return {
    updatedAt: 0,
    turn: 0,
    history: [],
    drafts: {},
    lastAnswer: '',
    continuation: false,
    pending: null,
    askedScopes: {},
  };
}

function toBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  return Array.isArray(content) ? content : [];
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => block && block.type === 'text')
      .map((block) => block.text)
      .join('\n');
  }
  return content === undefined || content === null ? '' : JSON.stringify(content);
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max)} …[gekürzt]` : text;
}

/** Behält nur Blöcke, die in einem späteren Zug sicher und nützlich sind. */
function cleanBlocks(message, { textOnly, toolResultChars }) {
  const out = [];
  for (const block of toBlocks(message.content)) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      // Zitate, Signaturen und Ähnliches fallen weg, nur der Text bleibt.
      if (typeof block.text === 'string' && block.text.trim()) out.push({ type: 'text', text: block.text });
    } else if (!textOnly && message.role === 'assistant' && block.type === 'tool_use') {
      out.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input || {} });
    } else if (!textOnly && message.role === 'user' && block.type === 'tool_result') {
      const result = {
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        content: truncate(toolResultText(block.content), toolResultChars),
      };
      if (block.is_error) result.is_error = true;
      out.push(result);
    }
    // thinking, redacted_thinking, fallback, server_tool_use und Server-Ergebnisse fallen weg:
    // Denkblöcke gelten nur in dem Zug, in dem sie entstanden sind.
  }
  return out;
}

/** Entfernt tool_use ohne passendes tool_result und umgekehrt. */
function pairTools(messages) {
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role === 'assistant') {
      const next = messages[i + 1];
      const resultIds = new Set(
        next && next.role === 'user'
          ? next.content.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
          : [],
      );
      message.content = message.content.filter((b) => b.type !== 'tool_use' || resultIds.has(b.id));
    } else {
      const prev = messages[i - 1];
      const useIds = new Set(
        prev && prev.role === 'assistant' ? prev.content.filter((b) => b.type === 'tool_use').map((b) => b.id) : [],
      );
      message.content = message.content.filter((b) => b.type !== 'tool_result' || useIds.has(b.tool_use_id));
    }
  }
}

/** Leere Nachrichten entfernen, aufeinanderfolgende gleicher Rolle zusammenführen. */
function mergeRoles(messages) {
  const out = [];
  for (const message of messages) {
    if (!message.content.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === message.role) {
      // tool_result-Blöcke müssen in einer Nutzernachricht vorne stehen.
      const merged = last.content.concat(message.content);
      last.content = merged.filter((b) => b.type === 'tool_result').concat(merged.filter((b) => b.type !== 'tool_result'));
    } else {
      out.push({ role: message.role, content: message.content.slice() });
    }
  }
  return out;
}

function isTurnStart(message) {
  return message.role === 'user' && message.content.some((b) => b.type === 'text');
}

/**
 * Bereitet einen Verlauf so auf, dass er als Anfang eines neuen Zuges gültig ist: ohne Denk- und
 * Server-Blöcke, mit vollständigen Werkzeugpaaren, abwechselnden Rollen, beginnend mit dem Nutzer
 * und höchstens maxTurns Nutzerzüge lang.
 */
function sanitizeHistory(messages, { maxTurns = 8, textOnly = false, toolResultChars = TOOL_RESULT_CHARS } = {}) {
  let list = (messages || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, content: cleanBlocks(m, { textOnly, toolResultChars }) }));

  for (let pass = 0; pass < 3; pass += 1) {
    pairTools(list);
    list = mergeRoles(list);
  }

  // Auf die letzten maxTurns Nutzerzüge kürzen.
  const starts = [];
  list.forEach((message, index) => {
    if (isTurnStart(message)) starts.push(index);
  });
  if (!starts.length) return [];
  const from = starts[Math.max(0, starts.length - maxTurns)];
  list = list.slice(from);
  pairTools(list);
  list = mergeRoles(list);
  while (list.length && list[0].role !== 'user') list.shift();
  return list;
}

function textOf(content) {
  return toBlocks(content)
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}

/** Für den Sitzungsspeicher ohne Datenbank: nur Text, klein genug für Alexas Grenzen. */
function compactHistoryForSession(history, maxTurns) {
  let list = sanitizeHistory(history, { maxTurns, textOnly: true });
  while (list.length > 2 && JSON.stringify(list).length > SESSION_HISTORY_CHARS) {
    list = sanitizeHistory(list.slice(2), { maxTurns, textOnly: true });
  }
  return list;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: Zeitüberschreitung nach ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

class StateManager {
  /**
   * @param {object} opts
   * @param {object|null} opts.store  DynamoStore/MemoryStore oder null (nur Sitzung)
   * @param {object} opts.attributesManager  vom ASK-SDK (Sitzungsattribute)
   */
  constructor({ store, attributesManager, userId, config, log, now = () => Date.now() }) {
    this.store = store;
    this.attributesManager = attributesManager;
    this.userId = userId;
    this.config = config;
    this.log = log;
    this.now = now;
    this.profile = emptyProfile();
    this.convo = emptyConvo();
    this.loadedFromStore = false;
  }

  get persistent() {
    return Boolean(this.store && this.loadedFromStore);
  }

  async load() {
    let record = null;
    if (this.store && this.userId) {
      try {
        record = await withTimeout(this.store.get(this.userId), 1500, 'Speicher lesen');
        this.loadedFromStore = true;
      } catch (err) {
        this.log.warn(`Zustand konnte nicht geladen werden: ${err.message}`);
      }
    }
    if (!record) {
      const session = this.sessionAttributes();
      if (session && session.claude) record = session.claude;
    }
    record = record || {};
    this.profile = Object.assign(emptyProfile(), record.profile || {});
    if (!Array.isArray(this.profile.facts)) this.profile.facts = [];
    const convo = Object.assign(emptyConvo(), record.convo || {});
    const ttlMs = this.config.contextTtlMinutes * 60 * 1000;
    if (!convo.updatedAt || this.now() - convo.updatedAt > ttlMs) {
      // Altes Gespräch verwerfen; Zugzähler bleibt, damit alte Entwürfe ungültig bleiben.
      this.convo = Object.assign(emptyConvo(), { turn: convo.turn || 0 });
    } else {
      this.convo = convo;
    }
    return this;
  }

  /** Sitzungsattribute; null, wenn die Anfrage zu keiner Sitzung gehört. */
  sessionAttributes() {
    if (!this.attributesManager) return null;
    try {
      return Object.assign({}, this.attributesManager.getSessionAttributes() || {});
    } catch (err) {
      return null;
    }
  }

  setSessionAttributes(attributes) {
    if (!this.attributesManager) return;
    try {
      this.attributesManager.setSessionAttributes(attributes);
    } catch (err) {
      // Anfrage ohne Sitzung: nichts zu speichern.
    }
  }

  /** Neuer Nutzerzug. Entwürfe aus früheren Zügen dürfen danach gesendet werden. */
  nextTurn() {
    this.convo.turn = (this.convo.turn || 0) + 1;
    return this.convo.turn;
  }

  resetConversation() {
    this.convo = Object.assign(emptyConvo(), { turn: this.convo.turn || 0 });
  }

  setHistory(messages) {
    this.convo.history = sanitizeHistory(messages, { maxTurns: this.config.historyMaxTurns });
  }

  /** Mail-Entwürfe vergessen, die mehr als 20 Züge alt sind. */
  pruneDrafts() {
    const drafts = this.convo.drafts || {};
    const keep = {};
    const minTurn = (this.convo.turn || 0) - 20;
    for (const [id, turn] of Object.entries(drafts)) {
      if (turn >= minTurn) keep[id] = turn;
    }
    this.convo.drafts = keep;
  }

  /**
   * Speichert nach einem Hintergrundauftrag. Das Gespräch bleibt, wie es geladen wurde, damit es
   * nicht künstlich verlängert wird. Ohne Datenbank gibt es nichts zu speichern.
   */
  async saveProfile(timeoutMs = 1500) {
    if (!(this.store && this.userId && this.loadedFromStore)) return false;
    try {
      await withTimeout(this.store.put(this.userId, { profile: this.profile, convo: this.convo }), Math.max(200, timeoutMs), 'Speicher schreiben');
      return true;
    } catch (err) {
      this.log.warn(`Zustand konnte nicht gespeichert werden: ${err.message}`);
      return false;
    }
  }

  /** Speichert den Zustand; timeoutMs begrenzt die Wartezeit, damit Alexas Zeitlimit hält. */
  async save(timeoutMs = 1500) {
    this.convo.updatedAt = this.now();
    this.pruneDrafts();
    if (this.store && this.userId && this.loadedFromStore) {
      try {
        await withTimeout(this.store.put(this.userId, { profile: this.profile, convo: this.convo }), Math.max(200, timeoutMs), 'Speicher schreiben');
        const attributes = this.sessionAttributes();
        if (attributes && attributes.claude) {
          delete attributes.claude;
          this.setSessionAttributes(attributes);
        }
        return;
      } catch (err) {
        this.log.warn(`Zustand konnte nicht gespeichert werden: ${err.message}`);
      }
    }
    const attributes = this.sessionAttributes();
    if (!attributes) return;
    // Ohne Datenbank: kompakte Fassung in den Sitzungsattributen.
    const convo = Object.assign({}, this.convo, {
      history: compactHistoryForSession(this.convo.history, Math.min(4, this.config.historyMaxTurns)),
    });
    if (convo.pending && JSON.stringify(convo.pending).length > SESSION_PENDING_CHARS) convo.pending = null;
    attributes.claude = { profile: this.profile, convo };
    this.setSessionAttributes(attributes);
  }
}

module.exports = {
  StateManager,
  compactHistoryForSession,
  emptyConvo,
  emptyProfile,
  sanitizeHistory,
  textOf,
};
