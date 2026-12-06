'use strict';

// Aufbereitung von Claudes Text für Alexas Sprachausgabe.

// Abkürzungen, nach denen ein Punkt kein Satzende ist (kleingeschrieben, ohne Punkt).
const ABBREVIATIONS = new Set([
  'z', 'b', 'bzw', 'ca', 'dr', 'nr', 'usw', 'evtl', 'ggf', 'inkl', 'mio', 'mrd', 'prof', 'st', 'str',
  'u', 'a', 'd', 'h', 'o', 'vgl', 'etc', 'jh', 'hr', 'fr', 'min', 'max', 'sek', 'std', 'tel', 'zb',
  'bspw', 'gem', 'mind', 'zzgl', 'abs', 'bzgl', 'ehem', 'allg', 'sog', 'v', 'chr', 'n', 'mo', 'di',
  'mi', 'do', 'sa', 'so', 'jan', 'feb', 'mär', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'okt', 'nov', 'dez',
]);

const EMOJI_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu;
const URL_RE = /\bhttps?:\/\/[^\s<>()\]]+/gi;

function hostOf(url) {
  try {
    return new URL(url.replace(/[.,;:!?]+$/, '')).hostname.replace(/^www\./, '');
  } catch (err) {
    return '';
  }
}

function ensureEndPunctuation(line) {
  const trimmed = line.trim();
  if (!trimmed) return '';
  return /[.!?:;…,]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Entfernt Markdown, Emojis und URLs, damit Alexa nichts Unaussprechliches vorliest.
 * Zeilenumbrüche werden zu Satzenden, damit die Sprachausgabe Pausen macht.
 */
function cleanForSpeech(text) {
  if (!text) return '';
  let out = String(text);
  out = out.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1');
  out = out.replace(/`([^`]*)`/g, '$1');
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1');
  out = out.replace(URL_RE, (url) => hostOf(url));
  out = out.replace(/\[\d+\]/g, '');
  out = out.replace(/(\*\*|__)(.+?)\1/g, '$2');
  out = out.replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?;:]|$)/g, '$1$2');
  out = out.replace(EMOJI_RE, '');

  const lines = out.split(/\r?\n/).map((line) => {
    let l = line;
    if (/^\s*\|?[\s:-]*\|[\s|:-]*$/.test(l)) return ''; // Tabellen-Trennzeile
    l = l.replace(/^\s{0,3}#{1,6}\s+/, '');
    l = l.replace(/^\s*>\s?/, '');
    l = l.replace(/^\s*(?:[-*•–]|\d{1,2}[.)])\s+/, '');
    if (l.includes('|')) l = l.split('|').map((cell) => cell.trim()).filter(Boolean).join(', ');
    return l;
  });

  const nonEmpty = lines.filter((line) => line.trim());
  if (nonEmpty.length > 1) {
    out = nonEmpty.map((line, index) => (index < nonEmpty.length - 1 ? ensureEndPunctuation(line) : line.trim())).join(' ');
  } else {
    out = nonEmpty.join(' ');
  }
  out = out.replace(/[*#]+/g, ' ');
  out = out.replace(/\s+([.,!?;:])/g, '$1');
  out = out.replace(/\s{2,}/g, ' ');
  return out.trim();
}

function escapeSsml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isBoundary(text, index) {
  const ch = text[index];
  if (ch === '!' || ch === '?' || ch === '…') return true;
  if (ch !== '.') return false;
  if (text[index - 1] === '.' ) return true; // Auslassungspunkte
  // Wort vor dem Punkt bestimmen.
  let start = index - 1;
  while (start >= 0 && /[\p{L}\p{N}]/u.test(text[start])) start -= 1;
  const word = text.slice(start + 1, index);
  if (!word) return true;
  if (/^\d+$/.test(word)) return false; // "6. Dezember", "3. Platz"
  if (word.length === 1) return false; // Initialen, "z. B."
  if (ABBREVIATIONS.has(word.toLowerCase())) return false;
  return true;
}

/**
 * Teilt Text in vollständige Sätze und einen unvollständigen Rest. Ein Satzende zählt nur,
 * wenn danach Leerraum folgt, damit beim Streaming kein halbes Wort abgeschnitten wird.
 */
function splitSentences(text) {
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (!/[.!?…]/.test(text[i])) continue;
    // Mehrere Satzzeichen zusammenfassen ("?!", "...").
    let end = i;
    while (end + 1 < text.length && /[.!?…"“”»«)]/.test(text[end + 1])) end += 1;
    if (end + 1 >= text.length || !/\s/.test(text[end + 1])) {
      i = end;
      continue;
    }
    if (!isBoundary(text, i)) {
      i = end;
      continue;
    }
    const sentence = text.slice(start, end + 1).trim();
    if (sentence) sentences.push(sentence);
    start = end + 1;
    i = end;
  }
  return { sentences, rest: text.slice(start) };
}

/** Kürzt an einer Satzgrenze auf höchstens maxChars Zeichen. */
function limitLength(text, maxChars) {
  if (!text || text.length <= maxChars) return text || '';
  const cut = text.slice(0, maxChars);
  const { sentences } = splitSentences(`${cut} `);
  if (sentences.length) return sentences.join(' ');
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > 0 ? lastSpace : maxChars)} …`;
}

/** Teilt Text in Stücke bis maxChars, möglichst an Satzgrenzen (für Progressive Responses). */
function chunkText(text, maxChars) {
  const chunks = [];
  let current = '';
  const { sentences, rest } = splitSentences(`${text} `);
  const parts = sentences.concat(rest.trim() ? [rest.trim()] : []);
  for (const part of parts) {
    if (part.length > maxChars) {
      if (current) chunks.push(current);
      current = '';
      let remaining = part;
      while (remaining.length > maxChars) {
        const slice = remaining.slice(0, maxChars);
        const space = slice.lastIndexOf(' ');
        const cutAt = space > maxChars / 2 ? space : maxChars;
        chunks.push(remaining.slice(0, cutAt).trim());
        remaining = remaining.slice(cutAt).trim();
      }
      current = remaining;
    } else if (!current) {
      current = part;
    } else if (current.length + 1 + part.length <= maxChars) {
      current = `${current} ${part}`;
    } else {
      chunks.push(current);
      current = part;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

module.exports = { chunkText, cleanForSpeech, escapeSsml, limitLength, splitSentences };
