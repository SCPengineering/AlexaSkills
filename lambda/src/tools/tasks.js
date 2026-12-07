'use strict';

const { ToolInputError } = require('../errors');

// Alexas eigene Einkaufs- und To-do-Listen sind für Skills seit Juli 2024 gesperrt.
// Deshalb nutzt Claude Google Aufgaben (Google Tasks) als Listen.

function stem(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]/g, '')
    .replace(/liste$/, '')
    .replace(/(en|n|s)$/, '');
}

async function resolveList(ctx, name, { create = false } = {}) {
  const lists = (await ctx.google.listTaskLists()).items || [];
  if (!name) return { list: lists[0] || null, lists, created: false };
  const wanted = stem(name);
  // Erst exakter Treffer, dann "Einkauf" in "Einkaufsliste", dann umgekehrt.
  let list =
    lists.find((l) => stem(l.title) === wanted) ||
    lists.find((l) => wanted.length > 2 && stem(l.title).includes(wanted)) ||
    lists.find((l) => stem(l.title).length > 3 && wanted.includes(stem(l.title)));
  let created = false;
  if (!list && create) {
    list = await ctx.google.createTaskList(name.charAt(0).toUpperCase() + name.slice(1));
    created = true;
  }
  return { list: list || null, lists, created };
}

function openTasks(items) {
  return (items || []).filter((t) => t.status !== 'completed' && t.title && t.title.trim());
}

const listTasks = {
  name: 'aufgaben_abrufen',
  phrase: 'Ich schaue in deine Listen.',
  description:
    'Liest offene Einträge aus Google Aufgaben (To-do- und Einkaufslisten). Ohne liste: die Standardliste. ' +
    'Das Ergebnis nennt auch die Namen aller Listen.',
  input_schema: {
    type: 'object',
    properties: { liste: { type: 'string', description: 'Name der Liste, z. B. "Einkaufsliste". Optional.' } },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const { list, lists } = await resolveList(ctx, input.liste);
    if (!list) {
      return { alle_listen: lists.map((l) => l.title), hinweis: input.liste ? `Keine Liste "${input.liste}" gefunden.` : 'Keine Listen vorhanden.' };
    }
    const tasks = openTasks((await ctx.google.listTasks(list.id)).items);
    return {
      liste: list.title,
      liste_id: list.id,
      alle_listen: lists.map((l) => l.title),
      anzahl: tasks.length,
      eintraege: tasks.map((t) => {
        const entry = { id: t.id, titel: t.title };
        if (t.due) entry.faellig = t.due.slice(0, 10);
        if (t.notes) entry.notiz = String(t.notes).slice(0, 120);
        return entry;
      }),
    };
  },
};

const addTasks = {
  name: 'aufgaben_hinzufuegen',
  phrase: null,
  description:
    'Fügt einen oder mehrere Einträge zu einer Liste in Google Aufgaben hinzu, z. B. "Milch, Eier und Brot auf die Einkaufsliste". ' +
    'Gibt es die Liste noch nicht, wird sie angelegt.',
  input_schema: {
    type: 'object',
    properties: {
      eintraege: { type: 'array', items: { type: 'string' }, description: 'Einzelne Einträge, jeder als eigener Text.' },
      liste: { type: 'string', description: 'Name der Liste, z. B. "Einkaufsliste" oder "To-do". Standard: Standardliste.' },
      faellig: { type: 'string', description: 'Optionales Fälligkeitsdatum YYYY-MM-DD.' },
      notiz: { type: 'string', description: 'Optionale Notiz.' },
    },
    required: ['eintraege'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const entries = input.eintraege.map((e) => e.trim()).filter(Boolean);
    if (!entries.length) throw new ToolInputError('Keine Einträge angegeben');
    if (input.faellig && !/^\d{4}-\d{2}-\d{2}$/.test(input.faellig)) throw new ToolInputError('faellig bitte als YYYY-MM-DD');
    const { list, created } = await resolveList(ctx, input.liste, { create: true });
    if (!list) throw new ToolInputError('Keine Liste gefunden');
    const added = [];
    for (const title of entries) {
      const body = { title };
      if (input.notiz) body.notes = input.notiz;
      if (input.faellig) body.due = `${input.faellig}T00:00:00.000Z`;
      // Nacheinander, damit die Reihenfolge erhalten bleibt.
      // eslint-disable-next-line no-await-in-loop
      const task = await ctx.google.insertTask(list.id, body);
      added.push(task.title);
    }
    const result = { liste: list.title, hinzugefuegt: added };
    if (created) result.liste_neu_angelegt = true;
    return result;
  },
};

const completeTask = {
  name: 'aufgabe_erledigen',
  phrase: null,
  description: 'Hakt einen Eintrag in Google Aufgaben ab, per id aus aufgaben_abrufen oder per Titel.',
  input_schema: {
    type: 'object',
    properties: {
      aufgabe_id: { type: 'string', description: 'ID aus aufgaben_abrufen.' },
      liste_id: { type: 'string', description: 'liste_id aus aufgaben_abrufen (zusammen mit aufgabe_id).' },
      titel: { type: 'string', description: 'Alternativ: Titel oder Teil davon.' },
      liste: { type: 'string', description: 'Alternativ: Name der Liste (mit titel).' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    let listId = input.liste_id;
    let taskId = input.aufgabe_id;
    let title = null;
    if (!taskId || !listId) {
      if (!input.titel) throw new ToolInputError('aufgabe_id mit liste_id oder titel angeben');
      const { list } = await resolveList(ctx, input.liste);
      if (!list) throw new ToolInputError('Liste nicht gefunden');
      const needle = input.titel.toLowerCase();
      const task = openTasks((await ctx.google.listTasks(list.id)).items).find((t) => t.title.toLowerCase().includes(needle));
      if (!task) throw new ToolInputError(`Kein offener Eintrag "${input.titel}" in "${list.title}"`);
      listId = list.id;
      taskId = task.id;
      title = task.title;
    }
    const updated = await ctx.google.patchTask(listId, taskId, { status: 'completed' });
    return { erledigt: true, titel: title || (updated && updated.title) };
  },
};

module.exports = [listTasks, addTasks, completeTask];
module.exports.resolveList = resolveList;
