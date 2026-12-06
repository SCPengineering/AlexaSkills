'use strict';

const { addDays, localDate } = require('./time');

// Für das Briefing ruft der Skill die Daten selbst und parallel ab, bevor er Claude fragt.
// Das spart einen ganzen Werkzeug-Durchgang und passt so in Alexas Zeitfenster.
const SOURCES = [
  { key: 'wetter', tool: 'wetter', input: () => ({ tage: 1 }) },
  { key: 'termine_heute', tool: 'kalender_termine', input: () => ({}) },
  { key: 'mails_seit_gestern_abend', tool: 'mails_abrufen', input: ({ yesterday }) => ({ seit: `${yesterday}T18:00`, nur_ungelesen: true, max: 15 }) },
  { key: 'aufgaben', tool: 'aufgaben_abrufen', input: () => ({}) },
];

const PREFETCH_MS = 3000;

/**
 * Ruft Wetter, Termine, Mails und Aufgaben gleichzeitig ab. Fehler (keine Verknüpfung, keine
 * Freigabe, Zeitüberschreitung) landen als Hinweis im Ergebnis, damit Claude sie erwähnen kann.
 */
async function collectBriefingData(registry, ctx) {
  const today = localDate(ctx.now, ctx.timeZone);
  const yesterday = addDays(today, -1);
  // Eigener, knapper Zeitrahmen, damit danach noch Zeit für Claude bleibt; per Stimme wird hier
  // nicht um Berechtigungen gebeten.
  const prefetchCtx = Object.assign({}, ctx, {
    deadline: Math.min(ctx.deadline, Date.now() + PREFETCH_MS + 500),
    canAskForPermission: () => false,
  });
  const results = await Promise.all(
    SOURCES.map(async (source, index) => {
      const execution = await registry.execute(
        { id: `vorab_${index}`, name: source.tool, input: source.input({ today, yesterday }) },
        prefetchCtx,
      );
      const result = execution.result || { is_error: true, content: 'nicht verfügbar' };
      return { key: source.key, ok: !result.is_error, content: result.content };
    }),
  );
  return results;
}

/** Daten und Vorgaben für das Briefing; stehen in der Nutzernachricht nach der Bitte. */
function briefingContext(data) {
  const sections = data.map((item) => {
    const body = item.ok ? item.content : `nicht verfügbar: ${item.content}`;
    return `<${item.key}>\n${body}\n</${item.key}>`;
  });
  return [
    'Diese Daten hat der Skill gerade abgerufen; ruf sie nicht noch einmal ab:',
    sections.join('\n'),
    '',
    'So soll das Briefing klingen: Begrüße mich kurz passend zur Tageszeit. Dann knapp und in dieser Reihenfolge: ' +
      'das Wetter heute mit Temperaturen und Regen; die Termine von heute mit Uhrzeit, höchstens fünf, sonst "und X weitere"; ' +
      'neue ungelesene Mails als Anzahl, dazu höchstens drei wichtige mit Absender und Thema, Werbung und Benachrichtigungen nur als Zahl; ' +
      'fällige oder überfällige Aufgaben. Lass weg, wozu es nichts gibt. Fehlt etwas, sag in einem halben Satz, warum. ' +
      'Insgesamt höchstens 90 Wörter. Schließ mit einer kurzen Frage, ob ich zu etwas mehr hören möchte.',
  ].join('\n');
}

module.exports = { SOURCES, briefingContext, collectBriefingData };
