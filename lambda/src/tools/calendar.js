'use strict';

const { ToolInputError } = require('../errors');
const {
  addDays,
  addMinutesLocal,
  describeDateString,
  describeForModel,
  localDate,
  localIso,
  parseDateInput,
  rfc3339,
  zonedToUtc,
} = require('../time');

const MAX_RANGE_DAYS = 62;

async function getCalendars(ctx) {
  if (ctx.cache.calendars) return ctx.cache.calendars;
  let calendars;
  if (ctx.config.googleCalendarIds.length) {
    calendars = ctx.config.googleCalendarIds.map((id) => ({ id, name: id, primary: id === 'primary' }));
  } else {
    const data = await ctx.google.listCalendars();
    calendars = (data.items || [])
      .filter((c) => !c.hidden && (c.primary || c.selected))
      .map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, primary: Boolean(c.primary) }));
    if (!calendars.length) calendars = [{ id: 'primary', name: 'Hauptkalender', primary: true }];
  }
  ctx.cache.calendars = calendars;
  return calendars;
}

/** Normalisiert eine Ortszeit-Eingabe zu "YYYY-MM-DDTHH:MM" bzw. "YYYY-MM-DD". */
function normalizeLocal(value, ctx, field) {
  const parsed = parseDateInput(value, ctx.timeZone);
  if (!parsed) throw new ToolInputError(`${field} bitte als YYYY-MM-DD oder YYYY-MM-DDTHH:MM (Ortszeit) angeben`);
  return {
    hasTime: parsed.hasTime,
    local: parsed.hasTime ? localIso(parsed.date, ctx.timeZone) : localDate(parsed.date, ctx.timeZone),
    date: parsed.date,
  };
}

function eventForModel(event, calendar, timeZone) {
  const allDay = Boolean(event.start && event.start.date);
  const out = { id: event.id };
  if (!calendar.primary) {
    out.kalender = calendar.name;
    out.kalender_id = calendar.id;
  }
  out.titel = event.summary || '(ohne Titel)';
  if (allDay) {
    out.ganztaegig = true;
    out.start = describeDateString(event.start.date);
    const lastDay = event.end && event.end.date ? addDays(event.end.date, -1) : event.start.date;
    if (lastDay !== event.start.date) out.ende = describeDateString(lastDay);
  } else {
    out.start = describeForModel(new Date(event.start.dateTime), timeZone);
    if (event.end && event.end.dateTime) out.ende = describeForModel(new Date(event.end.dateTime), timeZone);
  }
  if (event.location) out.ort = event.location;
  if (event.description) out.notiz = String(event.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (event.hangoutLink || (event.conferenceData && event.conferenceData.entryPoints)) out.online = true;
  return out;
}

function isDeclined(event) {
  return (event.attendees || []).some((a) => a.self && a.responseStatus === 'declined');
}

const listEvents = {
  name: 'kalender_termine',
  phrase: 'Ich schaue in deinen Kalender.',
  description:
    'Liest Termine aus dem Google Kalender des Nutzers (alle eingeblendeten Kalender, inklusive Feiertage, falls abonniert). ' +
    'Für Fragen wie "Was steht heute an?", "Habe ich morgen Nachmittag Zeit?" oder "Wann ist der Zahnarzt?". ' +
    'Ohne Angaben: heute. Für die Suche nach einem bestimmten Termin "suche" setzen und den Zeitraum großzügig wählen (bis 62 Tage).',
  input_schema: {
    type: 'object',
    properties: {
      von: { type: 'string', description: 'Beginn in Ortszeit: YYYY-MM-DD oder YYYY-MM-DDTHH:MM. Standard: heute 0 Uhr.' },
      bis: {
        type: 'string',
        description: 'Ende in Ortszeit. Ein reines Datum zählt einschließlich (bis Tagesende), ein Zeitpunkt ausschließlich. Standard: Ende des Tages von "von".',
      },
      suche: { type: 'string', description: 'Optionaler Suchbegriff (Titel, Ort, Beschreibung, Teilnehmer).' },
      max: { type: 'integer', description: 'Höchstzahl Termine, Standard 20.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const tz = ctx.timeZone;
    const today = localDate(ctx.now, tz);
    const from = input.von ? normalizeLocal(input.von, ctx, 'von') : { hasTime: false, local: today, date: zonedToUtc(today, tz) };
    const fromDate = from.hasTime ? from.date : zonedToUtc(from.local, tz);
    let toDate;
    if (input.bis) {
      const to = normalizeLocal(input.bis, ctx, 'bis');
      toDate = to.hasTime ? to.date : zonedToUtc(addDays(to.local, 1), tz);
    } else {
      toDate = zonedToUtc(addDays(localDate(fromDate, tz), 1), tz);
    }
    if (toDate <= fromDate) throw new ToolInputError('"bis" muss nach "von" liegen');
    if (toDate - fromDate > MAX_RANGE_DAYS * 86400000) throw new ToolInputError(`Zeitraum höchstens ${MAX_RANGE_DAYS} Tage`);

    const max = Math.min(Math.max(input.max || 20, 1), 50);
    const calendars = await getCalendars(ctx);
    const settled = await Promise.all(
      calendars.map((calendar) =>
        ctx.google
          .listEvents(calendar.id, {
            timeMin: rfc3339(fromDate, tz),
            timeMax: rfc3339(toDate, tz),
            singleEvents: true,
            orderBy: 'startTime',
            maxResults: max,
            q: input.suche,
            timeZone: tz,
          })
          .then((data) => ({ calendar, items: data.items || [] }))
          .catch((error) => ({ calendar, error })),
      ),
    );

    const failures = settled.filter((s) => s.error);
    if (failures.length === settled.length && failures.length) throw failures[0].error;

    const seen = new Set();
    const events = [];
    for (const { calendar, items } of settled.filter((s) => !s.error)) {
      for (const event of items) {
        if (event.status === 'cancelled' || isDeclined(event)) continue;
        const startKey = (event.start && (event.start.dateTime || event.start.date)) || '';
        const key = `${event.iCalUID || event.id}|${startKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sortKey = event.start && event.start.date ? zonedToUtc(event.start.date, tz).getTime() - 1 : new Date(startKey).getTime();
        events.push({ sortKey, model: eventForModel(event, calendar, tz) });
      }
    }
    events.sort((a, b) => a.sortKey - b.sortKey);

    const result = {
      zeitraum: `${describeForModel(fromDate, tz)} bis ${describeForModel(toDate, tz)}`,
      anzahl: events.length,
      termine: events.slice(0, max).map((e) => e.model),
    };
    if (events.length > max) result.weitere = events.length - max;
    if (failures.length) result.hinweis = `Nicht lesbar: ${failures.map((f) => f.calendar.name).join(', ')}`;
    return result;
  },
};

function buildTimes(input, ctx, existing) {
  const tz = ctx.timeZone;
  const start = normalizeLocal(input.start, ctx, 'start');
  const allDay = input.ganztaegig === true || !start.hasTime;
  if (allDay) {
    const startDay = start.local.slice(0, 10);
    let endExclusive = addDays(startDay, 1);
    if (input.ende) {
      const end = normalizeLocal(input.ende, ctx, 'ende');
      endExclusive = addDays(end.local.slice(0, 10), 1);
    } else if (existing && existing.start && existing.start.date && existing.end && existing.end.date) {
      const days = Math.round((Date.parse(existing.end.date) - Date.parse(existing.start.date)) / 86400000);
      endExclusive = addDays(startDay, Math.max(days, 1));
    }
    return { start: { date: startDay }, end: { date: endExclusive } };
  }
  let endLocal;
  if (input.ende) {
    const end = normalizeLocal(input.ende, ctx, 'ende');
    endLocal = end.hasTime ? end.local : `${end.local}T${start.local.slice(11)}`;
  } else if (input.dauer_minuten) {
    endLocal = addMinutesLocal(start.local, input.dauer_minuten);
  } else if (existing && existing.start && existing.start.dateTime && existing.end && existing.end.dateTime) {
    const minutes = Math.round((Date.parse(existing.end.dateTime) - Date.parse(existing.start.dateTime)) / 60000);
    endLocal = addMinutesLocal(start.local, minutes);
  } else {
    endLocal = addMinutesLocal(start.local, 60);
  }
  if (endLocal <= start.local) throw new ToolInputError('Das Ende muss nach dem Beginn liegen');
  return {
    start: { dateTime: `${start.local}:00`, timeZone: tz },
    end: { dateTime: `${endLocal}:00`, timeZone: tz },
  };
}

function summarizeCreated(event, calendarId, tz) {
  const calendar = { id: calendarId, name: calendarId, primary: calendarId === 'primary' };
  return eventForModel(event, calendar, tz);
}

const createEvent = {
  name: 'kalender_termin_erstellen',
  phrase: null,
  description:
    'Legt einen Termin im Google Kalender an (Standard: Hauptkalender). Ohne Uhrzeit oder mit ganztaegig=true wird es ein ganztägiger Termin. ' +
    'Ohne Ende oder Dauer dauert ein Termin 60 Minuten. Bestätige danach kurz Titel, Tag und Uhrzeit.',
  input_schema: {
    type: 'object',
    properties: {
      titel: { type: 'string', description: 'Titel des Termins.' },
      start: { type: 'string', description: 'Beginn in Ortszeit: YYYY-MM-DDTHH:MM, oder YYYY-MM-DD für ganztägig.' },
      ende: { type: 'string', description: 'Optionales Ende in Ortszeit (bei ganztägig: letzter Tag, einschließlich).' },
      dauer_minuten: { type: 'integer', description: 'Optionale Dauer in Minuten, wenn kein Ende angegeben ist.' },
      ganztaegig: { type: 'boolean', description: 'true für ganztägige Termine.' },
      ort: { type: 'string', description: 'Optionaler Ort.' },
      beschreibung: { type: 'string', description: 'Optionale Notiz.' },
      erinnerung_minuten: { type: 'integer', description: 'Optional: Benachrichtigung so viele Minuten vorher.' },
      kalender_id: { type: 'string', description: 'Optionale Kalender-ID aus kalender_termine. Standard: Hauptkalender.' },
    },
    required: ['titel', 'start'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const calendarId = input.kalender_id || 'primary';
    const body = Object.assign({ summary: input.titel }, buildTimes(input, ctx));
    if (input.ort) body.location = input.ort;
    if (input.beschreibung) body.description = input.beschreibung;
    if (input.erinnerung_minuten !== undefined) {
      body.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: Math.max(0, input.erinnerung_minuten) }] };
    }
    const event = await ctx.google.insertEvent(calendarId, body);
    return Object.assign({ erstellt: true }, summarizeCreated(event, calendarId, ctx.timeZone));
  },
};

const updateEvent = {
  name: 'kalender_termin_aendern',
  phrase: null,
  description:
    'Ändert einen bestehenden Termin (verschieben, umbenennen, Ort ändern). Die termin_id stammt aus kalender_termine. ' +
    'Wird nur der Beginn geändert, bleibt die Dauer gleich.',
  input_schema: {
    type: 'object',
    properties: {
      termin_id: { type: 'string', description: 'ID aus kalender_termine.' },
      kalender_id: { type: 'string', description: 'Kalender-ID aus kalender_termine, falls angegeben. Standard: Hauptkalender.' },
      titel: { type: 'string' },
      start: { type: 'string', description: 'Neuer Beginn in Ortszeit (YYYY-MM-DDTHH:MM oder YYYY-MM-DD).' },
      ende: { type: 'string', description: 'Neues Ende in Ortszeit.' },
      dauer_minuten: { type: 'integer' },
      ort: { type: 'string' },
      beschreibung: { type: 'string' },
    },
    required: ['termin_id'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const calendarId = input.kalender_id || 'primary';
    const body = {};
    if (input.titel) body.summary = input.titel;
    if (input.ort !== undefined) body.location = input.ort;
    if (input.beschreibung !== undefined) body.description = input.beschreibung;
    if (input.start || input.ende || input.dauer_minuten) {
      const existing = await ctx.google.getEvent(calendarId, input.termin_id);
      const startValue =
        input.start ||
        (existing.start && existing.start.dateTime
          ? localIso(new Date(existing.start.dateTime), ctx.timeZone)
          : existing.start && existing.start.date);
      Object.assign(body, buildTimes(Object.assign({}, input, { start: startValue }), ctx, input.ende || input.dauer_minuten ? null : existing));
    }
    if (!Object.keys(body).length) throw new ToolInputError('Keine Änderung angegeben');
    const event = await ctx.google.patchEvent(calendarId, input.termin_id, body);
    return Object.assign({ geaendert: true }, summarizeCreated(event, calendarId, ctx.timeZone));
  },
};

const deleteEvent = {
  name: 'kalender_termin_loeschen',
  phrase: null,
  description:
    'Löscht einen Termin (landet im Papierkorb von Google Kalender). Nur nach eindeutiger Bitte oder Bestätigung des Nutzers verwenden.',
  input_schema: {
    type: 'object',
    properties: {
      termin_id: { type: 'string', description: 'ID aus kalender_termine.' },
      kalender_id: { type: 'string', description: 'Kalender-ID aus kalender_termine, falls angegeben. Standard: Hauptkalender.' },
    },
    required: ['termin_id'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    await ctx.google.deleteEvent(input.kalender_id || 'primary', input.termin_id);
    return { geloescht: true };
  },
};

module.exports = [listEvents, createEvent, updateEvent, deleteEvent];
module.exports.getCalendars = getCalendars;
