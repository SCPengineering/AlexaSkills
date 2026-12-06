'use strict';

const { ToolInputError } = require('../errors');
const { normalize } = require('./matching');
const { clamp, germanNumber } = require('./util');

// Gemeinsame Befehlsform für alle Smart-Home-Anbindungen. Die Werkzeuge liefern deutsche
// Begriffe, die Adapter (Tuya, Home Assistant) übersetzen sie in ihre eigenen Befehle.

const ACTIONS = ['an', 'aus', 'umschalten', 'oeffnen', 'schliessen', 'stoppen', 'starten'];

const COLORS = {
  rot: [0, 100],
  red: [0, 100],
  orange: [30, 100],
  gelb: [55, 100],
  yellow: [55, 100],
  gruen: [120, 100],
  green: [120, 100],
  hellgruen: [90, 80],
  tuerkis: [170, 90],
  cyan: [185, 100],
  hellblau: [200, 70],
  blau: [235, 100],
  blue: [235, 100],
  dunkelblau: [240, 100],
  lila: [275, 90],
  violett: [280, 100],
  purple: [275, 90],
  magenta: [300, 100],
  pink: [320, 70],
  rosa: [340, 45],
};

const WHITE_TEMPS = {
  warmweiss: 2700,
  warm: 2700,
  gemuetlich: 2700,
  neutral: 4000,
  neutralweiss: 4000,
  naturweiss: 4000,
  weiss: 4000,
  white: 4000,
  kalt: 6500,
  kaltweiss: 6500,
  tageslicht: 6500,
  hell: 6500,
};

function hexToHs(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  h = Math.round((h * 60 + 360) % 360);
  const s = max ? Math.round((d / max) * 100) : 0;
  return { h, s };
}

/** "rot", "#ff8800", "warmweiß" -> { h, s } oder { kelvin }. */
function parseColor(text) {
  if (!text) return null;
  const hex = hexToHs(text);
  if (hex) return hex;
  const key = normalize(text).replace(/ /g, '');
  if (COLORS[key]) return { h: COLORS[key][0], s: COLORS[key][1] };
  if (WHITE_TEMPS[key]) return { kelvin: WHITE_TEMPS[key] };
  throw new ToolInputError(`Farbe "${text}" kenne ich nicht. Möglich sind z. B. rot, orange, gelb, grün, türkis, blau, lila, pink, warmweiß, kaltweiß oder #RRGGBB.`);
}

/** "warm", "kalt", "4000", "4000K" -> Kelvin. */
function parseColorTemp(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(String(value).replace(/k$/i, '').trim());
  if (Number.isFinite(number)) return clamp(Math.round(number), 2000, 6500);
  const key = normalize(value).replace(/ /g, '');
  if (WHITE_TEMPS[key]) return WHITE_TEMPS[key];
  throw new ToolInputError('farbtemperatur bitte als warm, neutral, kalt oder in Kelvin angeben');
}

/** Baut aus der Werkzeugeingabe einen Befehl. */
function buildCommand(input) {
  const cmd = { action: input.aktion || null };
  if (cmd.action && !ACTIONS.includes(cmd.action)) throw new ToolInputError(`aktion muss eines von ${ACTIONS.join(', ')} sein`);
  if (input.helligkeit !== undefined) cmd.brightness = clamp(Math.round(input.helligkeit), 1, 100);
  if (input.farbe) {
    const color = parseColor(input.farbe);
    if (color.kelvin) cmd.kelvin = color.kelvin;
    else cmd.color = color;
  }
  const kelvin = parseColorTemp(input.farbtemperatur);
  if (kelvin) cmd.kelvin = kelvin;
  if (input.position !== undefined) cmd.position = clamp(Math.round(input.position), 0, 100);
  if (input.temperatur !== undefined) cmd.temperature = Math.round(Number(input.temperatur) * 2) / 2;
  if (input.uebergang_minuten !== undefined) cmd.transitionSec = clamp(Math.round(input.uebergang_minuten * 60), 0, 3600);

  if (!cmd.action) {
    if (cmd.brightness !== undefined || cmd.color || cmd.kelvin) cmd.action = 'an';
    else if (cmd.position !== undefined || cmd.temperature !== undefined) cmd.action = 'einstellen';
    else throw new ToolInputError('aktion fehlt (an, aus, umschalten, oeffnen, schliessen, stoppen oder starten)');
  }
  if (cmd.action === 'aus' && (cmd.brightness !== undefined || cmd.color || cmd.kelvin)) {
    throw new ToolInputError('Helligkeit oder Farbe passen nicht zu "aus"');
  }
  return cmd;
}

const ACTION_WORDS = {
  an: 'an',
  aus: 'aus',
  umschalten: 'umschalten',
  oeffnen: 'öffnen',
  schliessen: 'schließen',
  stoppen: 'stoppen',
  starten: 'starten',
  einstellen: 'einstellen',
};

/** "an, 80 %, warmweiß" für Rückmeldungen und Zeitplannamen. */
function describeCommand(cmd) {
  const parts = [ACTION_WORDS[cmd.action] || cmd.action];
  if (cmd.brightness !== undefined) parts.push(`${cmd.brightness} %`);
  if (cmd.color) {
    const name = Object.keys(COLORS).find((key) => COLORS[key][0] === cmd.color.h && COLORS[key][1] === cmd.color.s);
    parts.push(name ? `Farbe ${name}` : `Farbton ${cmd.color.h}°`);
  }
  if (cmd.kelvin) parts.push(cmd.kelvin <= 3000 ? 'warmweiß' : cmd.kelvin >= 5500 ? 'kaltweiß' : 'neutralweiß');
  if (cmd.position !== undefined) parts.push(`Position ${cmd.position} %`);
  if (cmd.temperature !== undefined) parts.push(`${germanNumber(cmd.temperature)} Grad`);
  if (cmd.transitionSec) parts.push(`über ${Math.round(cmd.transitionSec / 60)} Minuten`);
  return parts.join(', ');
}

module.exports = { ACTIONS, buildCommand, describeCommand, hexToHs, parseColor, parseColorTemp };
