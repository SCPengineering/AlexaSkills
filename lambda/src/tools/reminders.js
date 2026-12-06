'use strict';

const { ToolInputError } = require('../errors');
const { describeForModel, localIso, parseDateInput, zonedToUtc } = require('../time');

const DAY_CODES = { MO: 'MO', DI: 'TU', MI: 'WE', DO: 'TH', FR: 'FR', SA: 'SA', SO: 'SU' };
const DAY_NAMES = { MO: 'Mo', TU: 'Di', WE: 'Mi', TH: 'Do', FR: 'Fr', SA: 'Sa', SU: 'So' };

function parseClock(value) {
  const match = /^(\d{1,2})[:.](\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** Baut den Request-Body für die Alexa Reminders API. */
function buildReminderRequest(input, { timeZone, now, locale }) {
  const text = String(input.text || '').trim().slice(0, 240);
  if (!text) throw new ToolInputError('text fehlt');
  const nowLocal = `${localIso(now, timeZone)}:00.000`;
  const trigger = {};

  if (input.wiederholung) {
    const { rhythmus, tage, uhrzeit } = input.wiederholung;
    const clock = parseClock(uhrzeit);
    if (!clock) throw new ToolInputError('wiederholung.uhrzeit bitte als HH:MM');
    let rule;
    if (rhythmus === 'taeglich') {
      rule = `FREQ=DAILY;BYHOUR=${clock.hour};BYMINUTE=${clock.minute};BYSECOND=0;INTERVAL=1;`;
    } else {
      let days;
      if (rhythmus === 'werktags') days = ['MO', 'DI', 'MI', 'DO', 'FR'];
      else if (rhythmus === 'wochenende') days = ['SA', 'SO'];
      else days = tage || [];
      if (!days.length) throw new ToolInputError('Für rhythmus "woechentlich" bitte tage angeben, z. B. ["MO","DO"]');
      rule = `FREQ=WEEKLY;BYDAY=${days.map((d) => DAY_CODES[d]).join(',')};BYHOUR=${clock.hour};BYMINUTE=${clock.minute};BYSECOND=0;INTERVAL=1;`;
    }
    trigger.type = 'SCHEDULED_ABSOLUTE';
    trigger.timeZoneId = timeZone;
    trigger.recurrence = { startDateTime: nowLocal, recurrenceRules: [rule] };
    if (input.ende) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.ende)) throw new ToolInputError('ende bitte als YYYY-MM-DD');
      trigger.recurrence.endDateTime = `${input.ende}T23:59:00.000`;
    }
  } else if (input.in_minuten) {
    if (input.in_minuten < 1) throw new ToolInputError('in_minuten muss mindestens 1 sein');
    trigger.type = 'SCHEDULED_RELATIVE';
    trigger.offsetInSeconds = Math.round(input.in_minuten * 60);
  } else if (input.zeitpunkt) {
    const parsed = parseDateInput(input.zeitpunkt, timeZone);
    if (!parsed || !parsed.hasTime) throw new ToolInputError('zeitpunkt bitte als YYYY-MM-DDTHH:MM (Ortszeit)');
    if (parsed.date.getTime() <= now.getTime()) throw new ToolInputError('Der Zeitpunkt liegt in der Vergangenheit');
    trigger.type = 'SCHEDULED_ABSOLUTE';
    trigger.scheduledTime = `${localIso(parsed.date, timeZone)}:00.000`;
    trigger.timeZoneId = timeZone;
  } else {
    throw new ToolInputError('Bitte zeitpunkt, in_minuten oder wiederholung angeben');
  }

  return {
    requestTime: nowLocal,
    trigger,
    alertInfo: { spokenInfo: { content: [{ locale: locale || 'de-DE', text }] } },
    pushNotification: { status: 'ENABLED' },
  };
}

function describeRule(rule) {
  const parts = {};
  for (const piece of String(rule).split(';')) {
    const [key, value] = piece.split('=');
    if (key) parts[key] = value;
  }
  const time = `${String(parts.BYHOUR || 0).padStart(2, '0')}:${String(parts.BYMINUTE || 0).padStart(2, '0')}`;
  if (parts.FREQ === 'DAILY') return `täglich ${time}`;
  if (parts.FREQ === 'WEEKLY') {
    const days = (parts.BYDAY || '').split(',').map((d) => DAY_NAMES[d] || d).join(',');
    return `wöchentlich ${days} ${time}`;
  }
  return rule;
}

function reminderForModel(alert, timeZone) {
  const text =
    (alert.alertInfo && alert.alertInfo.spokenInfo && alert.alertInfo.spokenInfo.content && alert.alertInfo.spokenInfo.content[0] &&
      alert.alertInfo.spokenInfo.content[0].text) || '';
  const out = { id: alert.alertToken, text };
  const trigger = alert.trigger || {};
  if (trigger.recurrence && trigger.recurrence.recurrenceRules) {
    out.wiederholung = trigger.recurrence.recurrenceRules.map(describeRule).join('; ');
  } else if (trigger.scheduledTime) {
    const date = /[zZ]|[+-]\d{2}:\d{2}$/.test(trigger.scheduledTime)
      ? new Date(trigger.scheduledTime)
      : zonedToUtc(trigger.scheduledTime.slice(0, 16), trigger.timeZoneId || timeZone);
    if (date) out.zeitpunkt = describeForModel(date, timeZone);
  }
  return out;
}

const createReminder = {
  name: 'erinnerung_erstellen',
  phrase: null,
  description:
    'Legt eine Alexa-Erinnerung an: Zur Zeit spielt das Echo-Gerät einen Ton und sagt den Text, dazu kommt eine Benachrichtigung aufs Handy. ' +
    'Einmalig (zeitpunkt oder in_minuten) oder wiederkehrend (wiederholung), z. B. als Weck-Erinnerung jeden Werktag um 6:30. ' +
    'Hinweis: Alexas echten Wecker kann ein Skill nicht stellen; eine Erinnerung ist der Ersatz dafür.',
  input_schema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Was Alexa sagen soll, kurz, z. B. "Zeit aufzustehen" oder "Müll rausbringen".' },
      zeitpunkt: { type: 'string', description: 'Einmalig: YYYY-MM-DDTHH:MM in Ortszeit.' },
      in_minuten: { type: 'number', description: 'Einmalig relativ: in so vielen Minuten.' },
      wiederholung: {
        type: 'object',
        description: 'Wiederkehrend.',
        properties: {
          rhythmus: { type: 'string', enum: ['taeglich', 'werktags', 'wochenende', 'woechentlich'] },
          tage: { type: 'array', items: { type: 'string', enum: ['MO', 'DI', 'MI', 'DO', 'FR', 'SA', 'SO'] }, description: 'Nur für woechentlich.' },
          uhrzeit: { type: 'string', description: 'HH:MM' },
        },
        required: ['rhythmus', 'uhrzeit'],
        additionalProperties: false,
      },
      ende: { type: 'string', description: 'Optional für Wiederholungen: letzter Tag YYYY-MM-DD.' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const body = buildReminderRequest(input, { timeZone: ctx.timeZone, now: ctx.now, locale: ctx.locale });
    const created = await ctx.alexa.createReminder(body);
    const result = { erstellt: true, id: created && created.alertToken, text: body.alertInfo.spokenInfo.content[0].text };
    if (body.trigger.recurrence) result.wiederholung = body.trigger.recurrence.recurrenceRules.map(describeRule).join('; ');
    if (body.trigger.scheduledTime) result.zeitpunkt = describeForModel(zonedToUtc(body.trigger.scheduledTime.slice(0, 16), ctx.timeZone), ctx.timeZone);
    if (body.trigger.offsetInSeconds) result.in_minuten = Math.round(body.trigger.offsetInSeconds / 60);
    return result;
  },
};

const listReminders = {
  name: 'erinnerungen_abrufen',
  phrase: null,
  description: 'Listet die aktiven Alexa-Erinnerungen, die dieser Skill angelegt hat (auch wiederkehrende Weck-Erinnerungen).',
  input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async run(input, ctx) {
    const data = await ctx.alexa.listReminders();
    const alerts = ((data && data.alerts) || []).filter((a) => a.status !== 'COMPLETED');
    return { anzahl: alerts.length, erinnerungen: alerts.map((a) => reminderForModel(a, ctx.timeZone)) };
  },
};

const deleteReminder = {
  name: 'erinnerung_loeschen',
  phrase: null,
  description: 'Löscht eine Alexa-Erinnerung dieses Skills. Die id stammt aus erinnerungen_abrufen.',
  input_schema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'id aus erinnerungen_abrufen.' } },
    required: ['id'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    await ctx.alexa.deleteReminder(input.id);
    return { geloescht: true };
  },
};

module.exports = [createReminder, listReminders, deleteReminder];
module.exports.buildReminderRequest = buildReminderRequest;
