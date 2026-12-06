'use strict';

const { ToolInputError } = require('../errors');
const { describeForModel } = require('../time');

function isoDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let out = 'PT';
  if (hours) out += `${hours}H`;
  if (minutes) out += `${minutes}M`;
  if (seconds || (!hours && !minutes)) out += `${seconds}S`;
  return out;
}

function parseIsoDuration(value) {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(value || ''));
  if (!match) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

function describeSeconds(total) {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} Std ${minutes % 60} Min`;
  if (minutes) return seconds ? `${minutes} Min ${seconds} Sek` : `${minutes} Min`;
  return `${seconds} Sek`;
}

const createTimer = {
  name: 'timer_stellen',
  phrase: null,
  description:
    'Stellt einen Alexa-Timer auf dem Echo-Gerät (höchstens 2 Stunden). Mit "ansage" sagt Alexa beim Ablauf diesen Text, sonst klingelt sie nur. ' +
    'Für längere Zeiten oder feste Uhrzeiten erinnerung_erstellen nutzen.',
  input_schema: {
    type: 'object',
    properties: {
      minuten: { type: 'number', description: 'Dauer in Minuten (Bruchteile erlaubt).' },
      sekunden: { type: 'integer', description: 'Zusätzliche Sekunden.' },
      bezeichnung: { type: 'string', description: 'Name des Timers, z. B. "Nudeln".' },
      ansage: { type: 'string', description: 'Optional: Text, den Alexa beim Ablauf sagt.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const total = Math.round((input.minuten || 0) * 60 + (input.sekunden || 0));
    if (total <= 0) throw new ToolInputError('Dauer fehlt');
    if (total > 7200) throw new ToolInputError('Timer gehen höchstens 2 Stunden. Nimm erinnerung_erstellen für längere Zeiten.');
    const body = {
      duration: isoDuration(total),
      creationBehavior: { displayExperience: { visibility: 'VISIBLE' } },
      triggeringBehavior: {
        operation: input.ansage
          ? { type: 'ANNOUNCE', textToAnnounce: [{ locale: ctx.locale || 'de-DE', text: input.ansage.slice(0, 240) }] }
          : { type: 'NOTIFY_ONLY' },
        notificationConfig: { playAudible: true },
      },
    };
    if (input.bezeichnung) body.timerLabel = input.bezeichnung.slice(0, 256);
    const timer = await ctx.alexa.createTimer(body);
    const result = { gestellt: true, id: timer && timer.id, dauer: describeSeconds(total) };
    if (input.bezeichnung) result.bezeichnung = input.bezeichnung;
    if (timer && timer.triggerTime) result.klingelt_um = describeForModel(new Date(timer.triggerTime), ctx.timeZone);
    return result;
  },
};

const listTimers = {
  name: 'timer_abrufen',
  phrase: null,
  description: 'Listet laufende und pausierte Timer dieses Skills mit Restzeit.',
  input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async run(input, ctx) {
    const data = await ctx.alexa.listTimers();
    const timers = ((data && data.timers) || []).map((t) => {
      const entry = { id: t.id, status: t.status };
      if (t.timerLabel) entry.bezeichnung = t.timerLabel;
      if (t.status === 'PAUSED' && t.remainingTimeWhenPaused) {
        const secs = parseIsoDuration(t.remainingTimeWhenPaused);
        if (secs !== null) entry.rest = describeSeconds(secs);
      } else if (t.triggerTime) {
        const secs = Math.max(0, Math.round((Date.parse(t.triggerTime) - ctx.now.getTime()) / 1000));
        entry.rest = describeSeconds(secs);
      }
      return entry;
    });
    return { anzahl: timers.length, timer: timers };
  },
};

const deleteTimer = {
  name: 'timer_loeschen',
  phrase: null,
  description: 'Bricht einen Timer ab (id aus timer_abrufen) oder alle Timer dieses Skills (ohne id).',
  input_schema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'id aus timer_abrufen; leer lassen für alle.' } },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    await ctx.alexa.deleteTimer(input.id);
    return { abgebrochen: input.id ? 1 : 'alle' };
  },
};

module.exports = [createTimer, listTimers, deleteTimer];
module.exports.isoDuration = isoDuration;
