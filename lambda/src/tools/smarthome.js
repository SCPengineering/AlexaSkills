'use strict';

const { ServiceError, ToolInputError } = require('../errors');
const { localIso, parseDateInput, zonedToUtc } = require('../time');
const { buildCommand, describeCommand } = require('../smarthome/commands');
const { describeDays, planTiming, smartHomeConfigured, wakeLightPlan } = require('../smarthome/index');
const { filterDevices } = require('../smarthome/matching');
const { mapLimit } = require('../smarthome/util');
const { DELIVERY_DELAY_MS, findJob, jobsOf, newJobId, pruneJobs, reportRecipient, runJob, sendEnergyReport } = require('../jobs');
const { buildReminderRequest } = require('./reminders');

// Werkzeuge für Smart Home (Tuya, Home Assistant), Zeitpläne auf den Geräten, Strommessung und
// Alexa-Sprachbefehle über Home Assistant. Sie erscheinen nur, wenn die Anbindung eingerichtet ist.

const enabled = (config) => smartHomeConfigured(config);
const haEnabled = (config) => Boolean(config.homeAssistantUrl && config.homeAssistantToken);

const COMMAND_PROPERTIES = {
  aktion: { type: 'string', enum: ['an', 'aus', 'umschalten', 'oeffnen', 'schliessen', 'stoppen', 'starten'], description: 'Was passieren soll. "starten" für Szenen. Ohne aktion, aber mit helligkeit oder farbe: einschalten.' },
  helligkeit: { type: 'number', description: 'Helligkeit in Prozent (1 bis 100).' },
  farbe: { type: 'string', description: 'Lichtfarbe, z. B. rot, orange, gelb, grün, türkis, blau, lila, pink, warmweiß, kaltweiß oder #RRGGBB.' },
  farbtemperatur: { type: 'string', description: 'Weißton: warm, neutral, kalt oder Kelvin (2700 bis 6500).' },
  position: { type: 'number', description: 'Rollladen-Position in Prozent (0 zu, 100 offen).' },
  temperatur: { type: 'number', description: 'Solltemperatur in Grad Celsius (Heizung, Thermostat).' },
};

const TIMING_PROPERTIES = {
  wiederholung: {
    type: 'object',
    description: 'Wiederkehrend, z. B. { "rhythmus": "werktags", "uhrzeit": "06:30" }.',
    properties: {
      rhythmus: { type: 'string', enum: ['taeglich', 'werktags', 'wochenende', 'woechentlich'] },
      tage: { type: 'array', items: { type: 'string', enum: ['MO', 'DI', 'MI', 'DO', 'FR', 'SA', 'SO'] }, description: 'Nur bei "woechentlich".' },
      uhrzeit: { type: 'string', description: 'HH:MM, Ortszeit.' },
    },
    required: ['rhythmus', 'uhrzeit'],
  },
  zeitpunkt: { type: 'string', description: 'Einmalig: YYYY-MM-DDTHH:MM (Ortszeit).' },
  in_minuten: { type: 'number', description: 'Einmalig in so vielen Minuten, z. B. "in einer halben Stunde aus" = 30.' },
};

function label(device) {
  return device.room ? `${device.name} (${device.room})` : device.name;
}

/** Löst alle Ziele auf. Mehrdeutiges und Unbekanntes kommt als Rückfrage zurück. */
function resolveAll(smartHome, devices, ziele) {
  const targets = new Map();
  const mehrdeutig = [];
  const nichtGefunden = [];
  let fromGroup = false;
  for (const ziel of ziele) {
    const resolved = smartHome.resolve(devices, ziel);
    if (resolved.devices) {
      if (resolved.devices.length > 1) fromGroup = true;
      for (const device of resolved.devices) targets.set(device.id, device);
    } else if (resolved.ambiguous) {
      mehrdeutig.push({ suche: ziel, kandidaten: resolved.ambiguous.slice(0, 8).map(label) });
    } else {
      nichtGefunden.push({ suche: ziel, vorschlaege: resolved.suggestions.map(label) });
    }
  }
  return { targets: Array.from(targets.values()), mehrdeutig, nichtGefunden, fromGroup };
}

function addResolutionNotes(result, resolution) {
  if (resolution.mehrdeutig.length) {
    result.mehrdeutig = resolution.mehrdeutig;
    result.hinweis = 'Bei mehrdeutigen Namen nichts raten: Nachfragen und die Kandidaten nennen.';
  }
  if (resolution.nichtGefunden.length) result.nicht_gefunden = resolution.nichtGefunden;
  return result;
}

const listDevices = {
  name: 'geraete_abrufen',
  phrase: null,
  enabled,
  description:
    'Listet Smart-Home-Geräte mit Raum und aktuellem Zustand: Licht, Steckdosen, Schalter, Rollläden, Heizung, Sensoren ' +
    '(Temperatur, Luftfeuchte, Fenster) und Szenen, bei Steckdosen mit Messfunktion auch die aktuelle Leistung in Watt. ' +
    'Mit "suche" nur passende Geräte, z. B. "Wohnzimmer", "Lichter", "Temperatur Bad", "Waschmaschine".',
  input_schema: {
    type: 'object',
    properties: {
      suche: { type: 'string', description: 'Optional: Name, Raum oder Art.' },
      nur_eingeschaltet: { type: 'boolean', description: 'Nur Geräte, die gerade an sind.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const { devices, errors } = await ctx.smartHome.devices();
    let list = input.suche ? filterDevices(devices, input.suche) : devices;
    const tuya = ctx.smartHome.adapter('tuya');
    if (tuya && list.length <= 8) await Promise.all(list.filter((d) => d.adapter === 'tuya' && d.type !== 'szene').map((d) => tuya.spec(d.nativeId).catch(() => null)));
    let entries = await Promise.all(
      list.map(async (device) => {
        const state = await ctx.smartHome.describe(device);
        const entry = { id: device.id, name: device.name, typ: device.type, zustand: state.text };
        if (device.room) entry.raum = device.room;
        entry._an = state.values.an === true || /^an\b/.test(state.text);
        return entry;
      }),
    );
    if (input.nur_eingeschaltet) entries = entries.filter((e) => e._an);
    entries.forEach((e) => delete e._an);
    const result = { anzahl: entries.length, geraete: entries.slice(0, 50) };
    if (entries.length > 50) result.hinweis = 'Liste gekürzt; mit "suche" eingrenzen.';
    if (!entries.length && input.suche) result.hinweis = `Nichts zu "${input.suche}" gefunden. Ohne suche kommen alle Geräte.`;
    if (errors.length) result.nicht_erreichbar = errors;
    return result;
  },
};

const controlDevices = {
  name: 'geraete_steuern',
  phrase: null,
  enabled,
  description:
    'Schaltet Smart-Home-Geräte sofort: an, aus, umschalten, dimmen, Farbe, Weißton, Rollläden, Heizung, Szenen starten. ' +
    'ziele sind Namen, wie der Nutzer sie sagt, z. B. "Stehlampe", "Licht im Wohnzimmer", "alle Lichter", "Steckdose Kaffeemaschine", oder ids aus geraete_abrufen. ' +
    'Mehrdeutige Namen schaltet das Werkzeug nicht, sondern meldet die Kandidaten.',
  input_schema: {
    type: 'object',
    properties: Object.assign({ ziele: { type: 'array', items: { type: 'string' }, description: 'Ein oder mehrere Geräte, Räume oder Gruppen.' } }, COMMAND_PROPERTIES),
    required: ['ziele'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const cmd = buildCommand(input);
    const { devices } = await ctx.smartHome.devices();
    const resolution = resolveAll(ctx.smartHome, devices, input.ziele || []);
    const result = { geschaltet: [] };
    const skipped = [];
    const failed = [];
    await mapLimit(resolution.targets, 5, async (device) => {
      try {
        const outcome = await ctx.smartHome.control(device, cmd);
        const entry = { geraet: label(device), aktion: outcome.done === 'gestartet' ? 'gestartet' : describeCommand(cmd) };
        if (outcome.hinweis) entry.hinweis = outcome.hinweis;
        result.geschaltet.push(entry);
      } catch (err) {
        if (resolution.fromGroup && err instanceof ToolInputError) skipped.push(label(device));
        else if (err instanceof ToolInputError || err instanceof ServiceError) failed.push({ geraet: label(device), fehler: err.message });
        else throw err;
      }
    });
    if (skipped.length) result.uebersprungen = `${skipped.join(', ')} (kann das nicht)`;
    if (failed.length) result.fehler = failed;
    return addResolutionNotes(result, resolution);
  },
};

function whenText(timing, cmd, device) {
  if (cmd.transitionSec && cmd.action === 'an' && device.type === 'licht') {
    const wake = wakeLightPlan(timing, cmd);
    return `${timing.days || timing.date ? timing.label.replace(/ um \d\d:\d\d Uhr$/, '') : 'täglich'}: ab ${wake.start} Uhr heller, um ${timing.time} Uhr ${cmd.brightness || 100} %`;
  }
  return timing.label;
}

const createSchedule = {
  name: 'zeitplan_erstellen',
  phrase: null,
  enabled,
  description:
    'Legt einen Zeitplan direkt im Smart Home an (Tuya-Timer auf dem Gerät bzw. Home-Assistant-Automation). Er läuft ohne Alexa weiter. ' +
    'Beispiele: Stehlampe werktags um 06:30 an; Steckdose Kaffeemaschine täglich um 22:00 aus; Licht in 30 Minuten aus; Rollladen am Wochenende um 9 Uhr öffnen. ' +
    'Lichtwecker: aktion "an", helligkeit und uebergang_minuten; die Uhrzeit ist der Zeitpunkt, an dem es hell sein soll.',
  input_schema: {
    type: 'object',
    properties: Object.assign(
      { ziele: { type: 'array', items: { type: 'string' }, description: 'Geräte wie bei geraete_steuern.' } },
      COMMAND_PROPERTIES,
      { uebergang_minuten: { type: 'number', description: 'Nur Licht: so viele Minuten vorher langsam heller werden (Lichtwecker).' } },
      TIMING_PROPERTIES,
      { name: { type: 'string', description: 'Optional: kurzer Name, z. B. "Morgenlicht".' } },
    ),
    required: ['ziele'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const cmd = buildCommand(input);
    if (cmd.action === 'umschalten') throw new ToolInputError('Für Zeitpläne bitte an oder aus statt umschalten');
    const timing = planTiming(input, { now: ctx.now, timeZone: ctx.timeZone });
    const { devices } = await ctx.smartHome.devices();
    const resolution = resolveAll(ctx.smartHome, devices, input.ziele || []);
    if (resolution.targets.length > 8) throw new ToolInputError('Das sind zu viele Geräte auf einmal; bitte genauer sagen, welche');
    const result = { angelegt: [] };
    const failed = [];
    await mapLimit(resolution.targets, 3, async (device) => {
      const alias = input.name || `${device.name} ${describeCommand(cmd)}, ${timing.label}`;
      try {
        const created = await ctx.smartHome.schedule(device, cmd, timing, { timeZone: ctx.timeZone, alias });
        const entry = { geraet: label(device), aktion: describeCommand(cmd), wann: whenText(timing, cmd, device) };
        if (created.countdown) entry.art = 'Countdown auf dem Gerät';
        if (created.id) entry.id = created.id;
        result.angelegt.push(entry);
      } catch (err) {
        if (err instanceof ToolInputError || err instanceof ServiceError) failed.push({ geraet: label(device), fehler: err.message });
        else throw err;
      }
    });
    if (failed.length) result.fehler = failed;
    return addResolutionNotes(result, resolution);
  },
};

function describeFunctions(functions) {
  const parts = [];
  for (const fn of functions || []) {
    if (/^switch/.test(fn.code) && typeof fn.value === 'boolean') parts.push(fn.value ? 'an' : 'aus');
    else if (fn.code === 'control') parts.push({ open: 'öffnen', close: 'schließen', stop: 'stoppen' }[fn.value] || fn.value);
    else if (/bright/.test(fn.code)) parts.push('Helligkeit');
    else if (/colour/.test(fn.code)) parts.push('Farbe');
    else if (fn.code === 'percent_control') parts.push(`Position ${fn.value} %`);
    else if (fn.code === 'temp_set') parts.push('Temperatur');
  }
  return Array.from(new Set(parts)).join(', ');
}

const listSchedules = {
  name: 'zeitplaene_abrufen',
  phrase: null,
  enabled,
  description: 'Listet Zeitpläne der Smart-Home-Geräte (auch die aus der App) mit id, Zeit, Aktion und ob sie aktiv sind. Mit "suche" nur für bestimmte Geräte.',
  input_schema: {
    type: 'object',
    properties: { suche: { type: 'string', description: 'Optional: Gerät oder Raum.' } },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const { devices } = await ctx.smartHome.devices();
    const candidates = (input.suche ? filterDevices(devices, input.suche) : devices).filter((d) => !['sensor', 'szene'].includes(d.type));
    const entries = [];
    const tuyaDevices = candidates.filter((d) => d.adapter === 'tuya').slice(0, 25);
    const lists = await mapLimit(tuyaDevices, 6, (device) => ctx.smartHome.adapter('tuya').listSchedules(device).catch(() => []));
    lists.forEach((list) => entries.push(...list));
    const ha = ctx.smartHome.adapter('ha');
    if (ha) {
      const haDevices = candidates.filter((d) => d.adapter === 'ha');
      if (input.suche && haDevices.length) {
        const haLists = await mapLimit(haDevices.slice(0, 10), 3, (device) => ha.listSchedules(device).catch(() => []));
        haLists.forEach((list) => entries.push(...list));
      } else if (!input.suche) {
        entries.push(...(await ha.listSchedules(null).catch(() => [])));
      }
    }
    const zeitplaene = entries.map((entry) => {
      const when = entry.date ? `einmalig am ${Number(entry.date.slice(8, 10))}.${Number(entry.date.slice(5, 7))}.` : describeDays(entry.days);
      const out = { id: entry.id, wann: `${when} um ${entry.times.join(', ')} Uhr`, aktiv: entry.enabled };
      if (entry.device) out.geraet = label(entry.device);
      const action = entry.functions ? describeFunctions(entry.functions) : '';
      if (entry.alias) out.name = entry.alias;
      if (action) out.aktion = action;
      if (!entry.fromClaude) out.aus_der_app = true;
      return out;
    });
    return { anzahl: zeitplaene.length, zeitplaene: zeitplaene.slice(0, 40) };
  },
};

const changeSchedule = {
  name: 'zeitplan_aendern',
  phrase: null,
  enabled,
  description: 'Löscht, pausiert oder reaktiviert einen Zeitplan (id aus zeitplaene_abrufen oder zeitplan_erstellen). Löschen nur, wenn der Nutzer es eindeutig will.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Zeitplan-id.' },
      aktion: { type: 'string', enum: ['loeschen', 'pausieren', 'fortsetzen'] },
    },
    required: ['id', 'aktion'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    ctx.smartHome.requireConfigured();
    const adapter = ctx.smartHome.adapterForScheduleId(input.id);
    if (input.aktion === 'loeschen') await adapter.deleteSchedule(input.id);
    else await adapter.setScheduleEnabled(input.id, input.aktion === 'fortsetzen');
    return { erledigt: input.aktion === 'loeschen' ? 'gelöscht' : input.aktion === 'pausieren' ? 'pausiert' : 'wieder aktiv', id: input.id };
  },
};

/** Sucht genau ein Gerät mit Strommessung. */
async function resolvePowerDevice(ctx, query) {
  const { devices } = await ctx.smartHome.devices();
  const powerDevices = devices.filter((d) => ctx.smartHome.adapterOf(d).supportsPower(d));
  if (!powerDevices.length) throw new ServiceError('Keines der Geräte misst Strom (es braucht eine Steckdose mit Verbrauchsmessung).');
  const resolved = ctx.smartHome.resolve(powerDevices, query);
  if (resolved.devices && resolved.devices.length === 1) return resolved.devices[0];
  const options = (resolved.devices || resolved.ambiguous || resolved.suggestions || []).map(label);
  const all = powerDevices.map(label);
  throw new ToolInputError(
    options.length
      ? `"${query}" ist nicht eindeutig. Infrage kommen: ${options.join(', ')}`
      : `Kein Gerät mit Strommessung heißt "${query}". Strom messen können: ${all.join(', ')}`,
  );
}

function parseMoment(value, ctx, name) {
  const text = String(value || '').trim();
  const clock = /^(\d{1,2})[:.](\d{2})$/.exec(text);
  if (clock) {
    const today = localIso(ctx.now, ctx.timeZone).slice(0, 10);
    return zonedToUtc(`${today}T${clock[1].padStart(2, '0')}:${clock[2]}`, ctx.timeZone).getTime();
  }
  const parsed = parseDateInput(text, ctx.timeZone);
  if (!parsed) throw new ToolInputError(`${name} bitte als YYYY-MM-DDTHH:MM oder HH:MM`);
  return parsed.date.getTime();
}

const MAX_WINDOW_MS = 7 * 24 * 3600 * 1000;
const NICE_INTERVALS = [10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MAX_ROWS = 20000;

/** Abstand der Werte in der Datei: wie gewünscht, aber höchstens MAX_ROWS Zeilen. */
function fitInterval(spanMs, wanted) {
  const base = Math.max(10, Math.min(3600, Math.round(wanted || 60)));
  if (spanMs / (base * 1000) <= MAX_ROWS) return base;
  return NICE_INTERVALS.find((sec) => sec >= base && spanMs / (sec * 1000) <= MAX_ROWS) || 3600;
}

/** Bis wann ein Werkzeug Daten laden darf, damit danach noch Zeit zum Senden bleibt. */
function loadDeadline(ctx, reserveMs) {
  const toolEnd = Math.min(Date.now() + ctx.config.toolTimeoutMs, ctx.deadline - 500);
  return toolEnd - reserveMs;
}

const energyReport = {
  name: 'strom_auswerten',
  phrase: 'Ich hole die Messwerte.',
  enabled,
  description:
    'Wertet den Stromverbrauch einer Steckdose mit Messfunktion für einen vergangenen Zeitraum aus (bis 7 Tage zurück): Durchschnitt, Spitze, kWh, ' +
    'Kosten. Mit per_mail=true geht eine CSV-Datei mit Minutenwerten an den Nutzer. Für einen fertigen Auftrag aus "Offene Aufträge" nur auftrag angeben.',
  input_schema: {
    type: 'object',
    properties: {
      geraet: { type: 'string', description: 'Gerät, z. B. "Waschmaschine".' },
      von: { type: 'string', description: 'Beginn, YYYY-MM-DDTHH:MM oder HH:MM (heute). Standard: heute 00:00.' },
      bis: { type: 'string', description: 'Ende, wie von. Standard: jetzt.' },
      minuten: { type: 'number', description: 'Alternativ: die letzten so vielen Minuten.' },
      intervall_sekunden: { type: 'integer', description: 'Abstand der Werte in der Datei, Standard 60.' },
      per_mail: { type: 'boolean', description: 'CSV-Datei per Mail an den Nutzer schicken.' },
      an: { type: 'string', description: 'Optional: andere Empfängeradresse (sonst die eigene).' },
      auftrag: { type: 'string', description: 'id eines geplanten Auftrags; verschickt dessen Messung.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    ctx.smartHome.requireConfigured();
    if (input.auftrag) {
      const job = findJob(ctx.profile, input.auftrag);
      if (!job) throw new ToolInputError('Diesen Auftrag gibt es nicht');
      if (job.status === 'gesendet') return { auftrag: 'schon erledigt', mail: `gesendet an ${job.an}` };
      if (ctx.now.getTime() < job.bis) throw new ToolInputError('Die Messung läuft noch; sie endet erst später');
      const { report, recipient } = await runJob(job, Object.assign({}, ctx, { deadline: loadDeadline(ctx, 1500) }));
      ctx.markProfileChanged();
      return Object.assign({}, report.summary, { mail: `CSV gesendet an ${recipient}`, auftrag: 'erledigt' });
    }
    if (!input.geraet) throw new ToolInputError('geraet fehlt');
    const device = await resolvePowerDevice(ctx, input.geraet);
    const now = ctx.now.getTime();
    let from;
    let to;
    if (input.minuten) {
      to = now;
      from = now - input.minuten * 60000;
    } else {
      to = input.bis ? parseMoment(input.bis, ctx, 'bis') : now;
      from = input.von ? parseMoment(input.von, ctx, 'von') : zonedToUtc(`${localIso(ctx.now, ctx.timeZone).slice(0, 10)}T00:00`, ctx.timeZone).getTime();
    }
    to = Math.min(to, now);
    if (from >= to) throw new ToolInputError('Der Zeitraum ist leer oder liegt in der Zukunft; für die Zukunft strom_messung_planen nutzen');
    if (to - from > MAX_WINDOW_MS) throw new ToolInputError('Höchstens 7 Tage auf einmal');
    if (now - from > MAX_WINDOW_MS + 3600000) throw new ToolInputError('Tuya hebt die Messwerte nur etwa eine Woche auf');
    const intervalSec = fitInterval(to - from, input.intervall_sekunden);
    const recipient = input.per_mail ? input.an || (await reportRecipient({ config: ctx.config, profile: ctx.profile, google: ctx.google })) : null;
    const report = await sendEnergyReport({
      device,
      adapter: ctx.smartHome.adapterOf(device),
      from,
      to,
      intervalSec,
      recipient,
      ctx: Object.assign({}, ctx, { deadline: loadDeadline(ctx, recipient ? 1500 : 300) }),
    });
    const result = Object.assign({}, report.summary);
    if (recipient) result.mail = `CSV gesendet an ${recipient}`;
    return result;
  },
};

const planMeasurement = {
  name: 'strom_messung_planen',
  phrase: null,
  enabled,
  description:
    'Plant eine Strommessung ab jetzt, z. B. "tracke die Waschmaschine drei Stunden lang minütlich und schick mir die Datei". ' +
    'Die Werte zeichnet das Gerät ohnehin auf; nach dem Ende kommt eine CSV-Datei per Mail, automatisch über den Helfer oder, ohne Helfer, ' +
    'nach einer Alexa-Erinnerung beim nächsten Gespräch. Höchstens 7 Tage.',
  input_schema: {
    type: 'object',
    properties: {
      geraet: { type: 'string', description: 'Gerät mit Strommessung.' },
      dauer_minuten: { type: 'number', description: 'Dauer ab jetzt, z. B. 180 für drei Stunden.' },
      bis: { type: 'string', description: 'Alternativ: Ende als HH:MM oder YYYY-MM-DDTHH:MM.' },
      intervall_sekunden: { type: 'integer', description: 'Abstand der Werte in der Datei, Standard 60.' },
      an: { type: 'string', description: 'Optional: andere Empfängeradresse.' },
    },
    required: ['geraet'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    ctx.smartHome.requireConfigured();
    const device = await resolvePowerDevice(ctx, input.geraet);
    const from = ctx.now.getTime();
    let to;
    if (input.dauer_minuten) to = from + input.dauer_minuten * 60000;
    else if (input.bis) {
      to = parseMoment(input.bis, ctx, 'bis');
      if (to <= from && /^\d{1,2}[:.]\d{2}$/.test(String(input.bis).trim())) to += 24 * 3600000;
    } else throw new ToolInputError('dauer_minuten oder bis fehlt');
    if (to - from < 60000) throw new ToolInputError('Mindestens eine Minute');
    if (to - from > MAX_WINDOW_MS) throw new ToolInputError('Höchstens 7 Tage');
    pruneJobs(ctx.profile, Date.now());
    const job = {
      id: newJobId(),
      typ: 'strom',
      geraet: device.id,
      name: device.name,
      von: from,
      bis: to,
      intervall: fitInterval(to - from, input.intervall_sekunden),
      an: input.an || null,
      status: 'geplant',
      erstellt: Date.now(),
      versand: null,
    };
    const dueAt = to + DELIVERY_DELAY_MS;
    const notes = [];
    // Der Helfer (Apps Script) braucht manchmal ein, zwei Sekunden; für die Erinnerung bleibt Zeit übrig.
    const helperBudget = Math.min(3500, loadDeadline(ctx, 800) - Date.now());
    if (ctx.helper && ctx.helper.configured && ctx.userId && helperBudget >= 800) {
      try {
        await ctx.helper.schedule({ id: job.id, at: dueAt, userId: ctx.userId, data: { jobId: job.id } }, helperBudget);
        job.versand = 'automatisch';
      } catch (err) {
        ctx.log.warn(`Helfer nicht erreichbar: ${err.message}`);
        notes.push('Der Helfer war nicht erreichbar, deshalb kommt stattdessen eine Erinnerung.');
      }
    }
    if (!job.versand) {
      const reminder = buildReminderRequest(
        { text: `Deine Strommessung für ${device.name} ist fertig. Sag: Alexa, frag Claude nach der Messung.`, zeitpunkt: localIso(new Date(dueAt), ctx.timeZone) },
        { timeZone: ctx.timeZone, now: ctx.now, locale: ctx.locale },
      );
      const created = await ctx.alexa.createReminder(reminder);
      job.versand = 'erinnerung';
      if (created && created.alertToken) job.erinnerung = created.alertToken;
    }
    jobsOf(ctx.profile).push(job);
    ctx.markProfileChanged();
    if (!ctx.hasPersistentStore) notes.push('Ohne Datenbank geht der Auftrag nach dem Gespräch verloren.');
    const result = {
      geplant: true,
      auftrag: job.id,
      geraet: label(device),
      von: `${localIso(new Date(from), ctx.timeZone).slice(11, 16)} Uhr`,
      bis: `${localIso(new Date(to), ctx.timeZone).replace('T', ' ')} Uhr`,
      intervall_sekunden: job.intervall,
      versand:
        job.versand === 'automatisch'
          ? 'automatisch per Mail, ein paar Minuten nach dem Ende'
          : 'Alexa erinnert zum Ende; beim nächsten Gespräch schickt Claude die Datei',
    };
    if (notes.length) result.hinweis = notes.join(' ');
    return result;
  },
};

const cancelJob = {
  name: 'auftrag_abbrechen',
  phrase: null,
  enabled,
  description: 'Bricht einen geplanten Auftrag ab (id aus "Offene Aufträge").',
  input_schema: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const job = findJob(ctx.profile, input.id);
    if (!job) throw new ToolInputError('Diesen Auftrag gibt es nicht');
    job.status = 'abgebrochen';
    job.erledigt = Date.now();
    const notes = [];
    if (job.versand === 'automatisch' && ctx.helper && ctx.helper.configured) {
      await ctx.helper.cancel(job.id).catch((err) => notes.push(`Helfer: ${err.message}`));
    }
    if (job.erinnerung) {
      await ctx.alexa.deleteReminder(job.erinnerung).catch(() => notes.push('Die Erinnerung bitte in der Alexa-App löschen.'));
    }
    ctx.markProfileChanged();
    const result = { abgebrochen: job.id };
    if (notes.length) result.hinweis = notes.join(' ');
    return result;
  },
};

const alexaCommand = {
  name: 'alexa_befehl',
  phrase: null,
  enabled: haEnabled,
  description:
    'Lässt Alexa einen Sprachbefehl auf einem Echo ausführen, als hätte man ihn gesagt (über Home Assistant). Für alles, was nur Alexa selbst kann: ' +
    'echte Wecker, Musik und Radio, Lautstärke, Geräte und Routinen, die nur in Alexa eingerichtet sind, Ankündigungen, Alexas Einkaufsliste. ' +
    'befehl ohne "Alexa", z. B. "Stell einen Wecker für 6:30 Uhr", "Spiel WDR 2", "Licht im Flur aus". Alexa antwortet auf dem Echo selbst.',
  input_schema: {
    type: 'object',
    properties: {
      befehl: { type: 'string', description: 'Der Satz für Alexa, ohne Aktivierungswort.' },
      geraet: { type: 'string', description: 'Optional: Name oder Raum des Echos, sonst das Standardgerät.' },
    },
    required: ['befehl'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const text = String(input.befehl || '')
      .replace(/^\s*alexa[,!]?\s*/i, '')
      .trim();
    if (!text) throw new ToolInputError('befehl ist leer');
    const echo = await ctx.smartHome.alexaCommand(text.slice(0, 200), input.geraet);
    return { gesendet: text, echo: echo.name, hinweis: 'Alexa führt das auf dem Echo aus und antwortet dort selbst. Antworte nur kurz.' };
  },
};

module.exports = [listDevices, controlDevices, createSchedule, listSchedules, changeSchedule, energyReport, planMeasurement, cancelJob, alexaCommand];
module.exports.resolveAll = resolveAll;
