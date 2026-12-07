'use strict';

const { AccountLinkRequiredError, PermissionRequiredError, ServiceError, ToolInputError } = require('../errors');
const { HttpError, TimeoutError } = require('../http');
const { SCOPES } = require('../alexa-api');

const calendarTools = require('./calendar');
const mailTools = require('./mail');
const taskTools = require('./tasks');
const contactTools = require('./contacts');
const reminderTools = require('./reminders');
const timerTools = require('./timers');
const weatherTools = require('./weather');
const memoryTools = require('./memory');
const sessionTools = require('./session');
const smartHomeTools = require('./smarthome');

const ALL_TOOLS = [].concat(
  calendarTools,
  mailTools,
  taskTools,
  contactTools,
  reminderTools,
  timerTools,
  weatherTools,
  memoryTools,
  smartHomeTools,
  sessionTools,
);

// Für diese Berechtigungen kann Alexa per Stimme um Erlaubnis fragen.
const VOICE_CONSENT_SCOPES = new Set([SCOPES.reminders, SCOPES.timers]);

const MAX_RESULT_CHARS = 12000;

/**
 * Prüft und normalisiert eine Werkzeugeingabe gegen eine (vereinfachte) JSON-Schema-Teilmenge.
 * Weil Eingaben gestreamt werden (eager_input_streaming), prüft der Server sie nicht selbst.
 */
function coerce(schema, value, path) {
  if (value === undefined || value === null) return { value: undefined };
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return { error: `${path} muss ein Objekt sein` };
      const out = {};
      for (const [key, propSchema] of Object.entries(schema.properties || {})) {
        const result = coerce(propSchema, value[key], `${path}.${key}`);
        if (result.error) return result;
        if (result.value !== undefined) out[key] = result.value;
      }
      for (const key of schema.required || []) {
        if (out[key] === undefined || out[key] === '') return { error: `${path}.${key} fehlt` };
      }
      return { value: out };
    }
    case 'array': {
      const arr = Array.isArray(value) ? value : [value];
      const out = [];
      for (let i = 0; i < arr.length; i += 1) {
        const result = coerce(schema.items || {}, arr[i], `${path}[${i}]`);
        if (result.error) return result;
        if (result.value !== undefined) out.push(result.value);
      }
      return { value: out };
    }
    case 'string': {
      const text = typeof value === 'string' ? value : String(value);
      if (schema.enum && !schema.enum.includes(text)) return { error: `${path} muss eines von ${schema.enum.join(', ')} sein` };
      return { value: text };
    }
    case 'integer':
    case 'number': {
      const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
      if (!Number.isFinite(n)) return { error: `${path} muss eine Zahl sein` };
      return { value: schema.type === 'integer' ? Math.round(n) : n };
    }
    case 'boolean': {
      if (typeof value === 'boolean') return { value };
      if (['true', 'ja', '1'].includes(String(value).toLowerCase())) return { value: true };
      if (['false', 'nein', '0'].includes(String(value).toLowerCase())) return { value: false };
      return { error: `${path} muss true oder false sein` };
    }
    default:
      return { value };
  }
}

function stringify(result) {
  if (result === undefined || result === null) return 'ok';
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)} …[gekürzt]` : text;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`Zeitüberschreitung nach ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

class ToolRegistry {
  constructor(config, tools = ALL_TOOLS) {
    this.config = config;
    // Werkzeuge mit enabled(config) erscheinen nur, wenn ihr Dienst eingerichtet ist (z. B. Smart Home).
    this.tools = tools.filter((tool) => !tool.enabled || tool.enabled(config));
    this.byName = new Map(tools.map((tool) => [tool.name, tool]));
  }

  /** Werkzeugliste für die API. Reihenfolge und Inhalt bleiben stabil (Prompt-Caching). */
  definitions({ city } = {}) {
    const defs = this.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.input_schema,
      eager_input_streaming: true,
    }));
    if (this.config.webSearch) {
      const search = {
        type: this.config.webSearchTool,
        name: 'web_search',
        max_uses: this.config.webSearchMaxUses,
      };
      if (city) {
        search.user_location = { type: 'approximate', city, country: 'DE', timezone: this.config.timeZone };
      }
      defs.push(search);
    }
    return defs;
  }

  /** Kurzer Satz, den Alexa sagt, während ein langsames Werkzeug läuft. */
  phraseFor(toolNames) {
    for (const name of toolNames) {
      if (name === 'web_search') return 'Ich schaue kurz im Netz nach.';
      const tool = this.byName.get(name);
      if (tool && tool.phrase) return tool.phrase;
    }
    return null;
  }

  /**
   * Führt einen Werkzeugaufruf aus. Ergebnis: { result: tool_result-Block } oder
   * { permission: scope }, wenn Alexa erst per Stimme um Erlaubnis fragen soll.
   */
  async execute(toolUse, ctx) {
    const tool = this.byName.get(toolUse.name);
    const fail = (message) => ({
      result: { type: 'tool_result', tool_use_id: toolUse.id, is_error: true, content: message },
    });
    if (!tool) return fail(`Unbekanntes Werkzeug: ${toolUse.name}`);

    const parsed = coerce(tool.input_schema, toolUse.input || {}, 'eingabe');
    if (parsed.error) return fail(`Ungültige Eingabe: ${parsed.error}`);

    const remaining = ctx.deadline - Date.now() - 500;
    const timeoutMs = Math.max(400, Math.min(this.config.toolTimeoutMs, remaining));
    const started = Date.now();
    try {
      const output = await withTimeout(Promise.resolve().then(() => tool.run(parsed.value || {}, ctx)), timeoutMs);
      ctx.log.debug(`Werkzeug ${tool.name} ok in ${Date.now() - started} ms`);
      return { result: { type: 'tool_result', tool_use_id: toolUse.id, content: stringify(output) } };
    } catch (err) {
      ctx.log.debug(`Werkzeug ${tool.name} Fehler nach ${Date.now() - started} ms: ${err.message}`);
      if (err instanceof PermissionRequiredError) {
        if (VOICE_CONSENT_SCOPES.has(err.scope) && ctx.canAskForPermission(err.scope)) {
          return { permission: err.scope };
        }
        ctx.flags.permissionScopes.add(err.scope);
        return fail(`Keine Berechtigung für ${err.label}. Der Nutzer muss sie in der Alexa-App unter Skills > Claude > Berechtigungen freigeben; eine Karte dazu liegt in der Alexa-App.`);
      }
      if (err instanceof AccountLinkRequiredError) {
        ctx.flags.linkAccount = true;
        return fail(`${err.message}. Der Nutzer muss den Skill in der Alexa-App mit Google verknüpfen; eine Karte dazu liegt in der Alexa-App.`);
      }
      if (err instanceof ToolInputError || err instanceof ServiceError) return fail(err.message);
      if (err instanceof TimeoutError) return fail('Zeitüberschreitung beim Abruf. Sag dem Nutzer, dass der Dienst gerade nicht schnell genug antwortet.');
      if (err instanceof HttpError) return fail(`Dienst meldet Fehler: ${err.message}`);
      ctx.log.error(`Werkzeug ${tool.name} fehlgeschlagen`, err);
      return fail(`Fehler: ${err.message}`);
    }
  }
}

module.exports = { ALL_TOOLS, ToolRegistry, coerce };
