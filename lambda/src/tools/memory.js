'use strict';

const { ToolInputError } = require('../errors');

const MAX_FACTS = 60;

const remember = {
  name: 'merken',
  phrase: null,
  description:
    'Merkt sich dauerhaft einen Fakt über den Nutzer oder eine Vorliebe (z. B. "trinkt Kaffee schwarz", "Schwester heißt Lena", "arbeitet in Köln"). ' +
    'Nur nutzen, wenn der Nutzer darum bittet oder etwas eindeutig Bleibendes über sich erzählt.',
  input_schema: {
    type: 'object',
    properties: { fakt: { type: 'string', description: 'Ein kurzer Satz in der dritten Person.' } },
    required: ['fakt'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const fact = input.fakt.trim().replace(/\s+/g, ' ').slice(0, 300);
    if (!fact) throw new ToolInputError('fakt ist leer');
    const facts = ctx.profile.facts || (ctx.profile.facts = []);
    if (!facts.some((f) => f.toLowerCase() === fact.toLowerCase())) facts.push(fact);
    if (facts.length > MAX_FACTS) facts.splice(0, facts.length - MAX_FACTS);
    ctx.markProfileChanged();
    const result = { gemerkt: fact, anzahl: facts.length };
    if (!ctx.hasPersistentStore) result.hinweis = 'Ohne Datenbank gilt das nur bis zum Ende dieses Gesprächs.';
    return result;
  },
};

const forget = {
  name: 'vergessen',
  phrase: null,
  description: 'Löscht gemerkte Fakten, die den Suchtext enthalten. Mit alles=true werden alle gemerkten Fakten gelöscht.',
  input_schema: {
    type: 'object',
    properties: {
      suchtext: { type: 'string', description: 'Teil des Fakts, der vergessen werden soll.' },
      alles: { type: 'boolean', description: 'true, um alles Gemerkte zu löschen.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    const facts = ctx.profile.facts || [];
    const before = facts.length;
    if (input.alles) {
      ctx.profile.facts = [];
    } else {
      if (!input.suchtext) throw new ToolInputError('suchtext oder alles=true angeben');
      const needle = input.suchtext.toLowerCase();
      ctx.profile.facts = facts.filter((f) => !f.toLowerCase().includes(needle));
    }
    ctx.markProfileChanged();
    return { entfernt: before - ctx.profile.facts.length, verbleibend: ctx.profile.facts.length };
  },
};

module.exports = [remember, forget];
