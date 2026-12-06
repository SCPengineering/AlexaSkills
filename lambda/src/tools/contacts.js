'use strict';

function toEntries(response) {
  return ((response && response.results) || [])
    .map((r) => r.person)
    .filter(Boolean)
    .map((person) => ({
      name: (person.names && person.names[0] && person.names[0].displayName) || '',
      emails: (person.emailAddresses || []).map((e) => e.value).filter(Boolean),
      telefon: (person.phoneNumbers || []).map((p) => p.value).filter(Boolean),
    }));
}

async function search(ctx, name) {
  const [contacts, others] = await Promise.all([
    ctx.google.searchContacts(name).then(toEntries, (error) => ({ error })),
    ctx.google.searchOtherContacts(name).then(toEntries, (error) => ({ error })),
  ]);
  if (contacts.error && others.error) throw contacts.error;
  return [].concat(contacts.error ? [] : contacts, others.error ? [] : others);
}

const searchContacts = {
  name: 'kontakte_suchen',
  phrase: null,
  description:
    'Sucht Personen in den Google-Kontakten und in Adressen, mit denen der Nutzer gemailt hat. Liefert Namen, E-Mail-Adressen und Telefonnummern. ' +
    'Vor jedem Mail-Entwurf an eine Person nutzen, statt Adressen zu raten.',
  input_schema: {
    type: 'object',
    properties: { name: { type: 'string', description: 'Name oder Teil davon, z. B. "Anna" oder "Müller".' } },
    required: ['name'],
    additionalProperties: false,
  },
  async run(input, ctx) {
    let results = await search(ctx, input.name);
    if (!results.length) {
      // Laut Google-Doku braucht die Suche einen Aufwärm-Aufruf mit leerer Anfrage.
      await Promise.all([
        ctx.google.searchContacts('').catch(() => null),
        ctx.google.searchOtherContacts('').catch(() => null),
      ]);
      results = await search(ctx, input.name);
    }
    const seen = new Set();
    const unique = [];
    for (const entry of results) {
      const key = (entry.emails[0] || entry.name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(entry);
    }
    return { treffer: unique.slice(0, 6) };
  },
};

module.exports = [searchContacts];
