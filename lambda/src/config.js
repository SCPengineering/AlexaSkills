'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Liest eine .env-Datei (KEY=VALUE pro Zeile) in process.env ein, ohne gesetzte Werte zu
 * überschreiben. Alexa-hosted Skills erlauben keine eigenen Umgebungsvariablen, deshalb legt
 * man dort im Code-Tab der Alexa-Konsole die Datei lambda/.env an. Sie steht in .gitignore.
 */
function loadDotEnv(filePath, env = process.env) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return false;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    const quoted = value.match(/^(['"])([\s\S]*)\1$/);
    if (quoted) {
      value = quoted[2];
    } else {
      // Kommentar am Zeilenende nur bei ungequoteten Werten entfernen.
      value = value.replace(/\s+#.*$/, '');
    }
    if (env[key] === undefined || env[key] === '') env[key] = value;
  }
  return true;
}

function num(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return ['1', 'true', 'ja', 'yes', 'on', 'an'].includes(String(value).trim().toLowerCase());
}

function str(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const trimmed = String(value).trim();
  return trimmed === '' ? fallback : trimmed;
}

function list(value) {
  const text = str(value, '');
  return text ? text.split(',').map((item) => item.trim()).filter(Boolean) : [];
}

/** Strompreis in Euro je kWh. "0,32", "0.32 €" und "32" (Cent) gehen alle. */
function price(value) {
  const text = str(value, '');
  if (!text) return null;
  const parsed = Number(text.replace(/[^0-9,.]/g, '').replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed > 5 ? parsed / 100 : parsed;
}

/**
 * Baut die Konfiguration aus Umgebungsvariablen. Alle Werte haben sinnvolle Standards,
 * nur ANTHROPIC_API_KEY ist Pflicht.
 */
function buildConfig(env = process.env) {
  return {
    anthropicApiKey: str(env.ANTHROPIC_API_KEY, ''),

    // Modell und Verhalten von Claude
    model: str(env.CLAUDE_MODEL, 'claude-opus-5-5'),
    effort: str(env.CLAUDE_EFFORT, 'low'),
    briefingEffort: str(env.CLAUDE_BRIEFING_EFFORT, str(env.CLAUDE_EFFORT, 'low')),
    speed: str(env.CLAUDE_SPEED, 'standard'),
    maxTokens: num(env.CLAUDE_MAX_TOKENS, 8192),
    fallbacks: str(env.CLAUDE_FALLBACKS, 'auto'),
    maxToolRounds: num(env.CLAUDE_MAX_TOOL_ROUNDS, 6),

    // Websuche (läuft bei Anthropic). Die Variante ohne dynamisches Filtern antwortet schneller,
    // was bei Alexas 8-Sekunden-Grenze zählt.
    webSearch: bool(env.WEB_SEARCH, true),
    webSearchTool: str(env.WEB_SEARCH_TOOL, 'web_search_20250305'),
    webSearchMaxUses: num(env.WEB_SEARCH_MAX_USES, 2),

    // Persönliches
    userName: str(env.USER_NAME, ''),
    timeZone: str(env.TIMEZONE, 'Europe/Berlin'),
    homeCity: str(env.HOME_CITY, ''),
    homeLat: num(env.HOME_LAT, null),
    homeLon: num(env.HOME_LON, null),
    googleCalendarIds: list(env.GOOGLE_CALENDAR_IDS),

    // Zeitverhalten: Alexa wartet höchstens etwa 8 Sekunden auf eine Antwort.
    responseBudgetMs: num(env.RESPONSE_BUDGET_MS, 7000),
    fillerAfterMs: num(env.FILLER_AFTER_MS, 2500),
    speakAsYouGoAfterMs: num(env.SPEAK_AS_YOU_GO_AFTER_MS, 3500),
    progressiveResponses: bool(env.PROGRESSIVE_RESPONSES, true),
    minClaudeCallMs: num(env.MIN_CLAUDE_CALL_MS, 1200),
    toolTimeoutMs: num(env.TOOL_TIMEOUT_MS, 4000),

    // Gesprächsverlauf
    historyMaxTurns: num(env.HISTORY_MAX_TURNS, 8),
    contextTtlMinutes: num(env.CONTEXT_TTL_MINUTES, 30),
    keepSessionOpen: str(env.KEEP_SESSION_OPEN, 'auto'),
    repromptText: str(env.REPROMPT_TEXT, 'Noch etwas?'),

    // Speicher: Alexa-hosted Skills setzen diese beiden Variablen selbst.
    dynamoTable: str(env.DYNAMODB_PERSISTENCE_TABLE_NAME, ''),
    dynamoRegion: str(env.DYNAMODB_PERSISTENCE_REGION, str(env.AWS_REGION, 'eu-west-1')),

    // Smart Home (optional): Tuya Cloud (Smart Life, Tuya Smart, viele Marken) und/oder Home Assistant.
    tuyaAccessId: str(env.TUYA_ACCESS_ID, ''),
    tuyaAccessSecret: str(env.TUYA_ACCESS_SECRET, ''),
    tuyaRegion: str(env.TUYA_REGION, 'eu'),
    tuyaUid: str(env.TUYA_UID, ''),
    homeAssistantUrl: str(env.HOME_ASSISTANT_URL, '').replace(/\/+$/, ''),
    homeAssistantToken: str(env.HOME_ASSISTANT_TOKEN, ''),
    homeAssistantExclude: list(env.HOME_ASSISTANT_EXCLUDE),
    smartHomeAllowSensitive: bool(env.SMART_HOME_ALLOW_SENSITIVE, false),
    // Raum des Echos: "mach das Licht an" ohne Raum meint dann die Lampen hier.
    echoRoom: str(env.ECHO_RAUM, ''),
    // Standard-Echo für Alexa-Sprachbefehle über Home Assistant.
    alexaDevice: str(env.ALEXA_GERAET, ''),

    // Strommessung: Preis für die Kostenangabe, Empfänger der CSV-Dateien und der Helfer, der
    // den Skill nach dem Ende einer Messung weckt (Google Apps Script, siehe helper/).
    electricityPrice: price(env.STROMPREIS),
    reportEmail: str(env.REPORT_EMAIL, ''),
    helperUrl: str(env.HELPER_URL, ''),
    helperSecret: str(env.HELPER_SECRET, ''),
    jobBudgetMs: num(env.JOB_BUDGET_MS, 6500),

    // Optional: Anfragen anderer Skills ablehnen (bei eigener Lambda-Funktion sinnvoll).
    skillId: str(env.ALEXA_SKILL_ID, ''),

    debug: bool(env.DEBUG_LOG, false),
  };
}

let cached = null;

function getConfig() {
  if (!cached) {
    loadDotEnv(path.join(__dirname, '..', '.env'));
    cached = buildConfig(process.env);
  }
  return cached;
}

module.exports = { buildConfig, getConfig, loadDotEnv, price };
