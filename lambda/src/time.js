'use strict';

// Zeitzonen-Rechnung ohne externe Bibliotheken (Intl reicht dafür, auch unter Node.js 16).

const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const WEEKDAYS_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTHS = [
  'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

const formatterCache = new Map();

function partsFormatter(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  try {
    partsFormatter(timeZone);
    return true;
  } catch (err) {
    return false;
  }
}

/** Kalenderteile eines Zeitpunkts in der gegebenen Zeitzone. */
function zonedParts(date, timeZone) {
  const parts = {};
  for (const part of partsFormatter(timeZone).formatToParts(date)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** Abstand der Zeitzone zu UTC in Minuten (Berlin im Winter: +60). */
function offsetMinutes(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;

/** Liest "YYYY-MM-DD" oder "YYYY-MM-DDTHH:MM[:SS]" (Ortszeit, ohne Zonenangabe). */
function parseLocal(value) {
  const match = LOCAL_RE.exec(String(value || '').trim());
  if (!match) return null;
  const result = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: match[4] !== undefined ? Number(match[4]) : 0,
    minute: match[5] !== undefined ? Number(match[5]) : 0,
    second: match[6] !== undefined ? Number(match[6]) : 0,
    hasTime: match[4] !== undefined,
  };
  if (result.month < 1 || result.month > 12 || result.day < 1 || result.hour > 23 || result.minute > 59 || result.second > 59) {
    return null;
  }
  const check = new Date(Date.UTC(result.year, result.month - 1, result.day));
  if (check.getUTCMonth() !== result.month - 1 || check.getUTCDate() !== result.day) return null;
  return result;
}

/** Wandelt eine Ortszeit der Zeitzone in einen echten Zeitpunkt (Date) um, inklusive Sommerzeit. */
function zonedToUtc(local, timeZone) {
  const p = typeof local === 'string' ? parseLocal(local) : local;
  if (!p) return null;
  const guess = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const firstOffset = offsetMinutes(new Date(guess), timeZone);
  let result = guess - firstOffset * 60000;
  const secondOffset = offsetMinutes(new Date(result), timeZone);
  if (secondOffset !== firstOffset) result = guess - secondOffset * 60000;
  return new Date(result);
}

/**
 * Liest Datumsangaben vom Modell: Ortszeit ohne Zone ("2026-12-07T10:00") oder ISO mit Zone.
 * Gibt { date, hasTime, local } zurück oder null.
 */
function parseDateInput(value, timeZone) {
  const text = String(value || '').trim();
  if (!text) return null;
  const local = parseLocal(text);
  if (local) return { date: zonedToUtc(local, timeZone), hasTime: local.hasTime, local };
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
    const ms = Date.parse(text);
    if (Number.isNaN(ms)) return null;
    const date = new Date(ms);
    return { date, hasTime: true, local: Object.assign(zonedParts(date, timeZone), { hasTime: true }) };
  }
  return null;
}

const pad = (n) => String(n).padStart(2, '0');

function formatParts(p, withTime = true) {
  const datePart = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return withTime ? `${datePart}T${pad(p.hour)}:${pad(p.minute)}` : datePart;
}

/** "YYYY-MM-DD" in der Zeitzone. */
function localDate(date, timeZone) {
  return formatParts(zonedParts(date, timeZone), false);
}

/** "YYYY-MM-DDTHH:MM" in der Zeitzone. */
function localIso(date, timeZone) {
  return formatParts(zonedParts(date, timeZone), true);
}

/** RFC 3339 mit Offset, z. B. "2026-12-07T10:00:00+01:00" (für Google-APIs). */
function rfc3339(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const offset = offsetMinutes(date, timeZone);
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${formatParts(p, true)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Datumsarithmetik auf "YYYY-MM-DD". */
function addDays(dateString, days) {
  const p = parseLocal(dateString);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Naive Minutenarithmetik auf Ortszeit-Strings (Sommerzeitwechsel spielen hier keine Rolle). */
function addMinutesLocal(localString, minutes) {
  const p = parseLocal(localString);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute + minutes, p.second));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function weekdayIndex(dateString) {
  const p = parseLocal(dateString);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

function weekdayName(dateString) {
  return WEEKDAYS[weekdayIndex(dateString)];
}

function weekdayShort(dateString) {
  return WEEKDAYS_SHORT[weekdayIndex(dateString)];
}

/** "Sonntag, 6. Dezember 2026, 18:24 Uhr" */
function describeNow(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const day = formatParts(p, false);
  return `${weekdayName(day)}, ${p.day}. ${MONTHS[p.month - 1]} ${p.year}, ${pad(p.hour)}:${pad(p.minute)} Uhr`;
}

/** Kompakte Form für Werkzeugergebnisse: "2026-12-07 10:00 (Mo)" bzw. "2026-12-07 (Mo)". */
function describeForModel(date, timeZone, withTime = true) {
  const p = zonedParts(date, timeZone);
  const day = formatParts(p, false);
  return withTime ? `${day} ${pad(p.hour)}:${pad(p.minute)} (${weekdayShort(day)})` : `${day} (${weekdayShort(day)})`;
}

function describeDateString(dateString) {
  return `${dateString} (${weekdayShort(dateString)})`;
}

module.exports = {
  MONTHS,
  WEEKDAYS,
  addDays,
  addMinutesLocal,
  describeDateString,
  describeForModel,
  describeNow,
  isValidTimeZone,
  localDate,
  localIso,
  offsetMinutes,
  parseDateInput,
  parseLocal,
  rfc3339,
  weekdayName,
  weekdayShort,
  zonedParts,
  zonedToUtc,
};
