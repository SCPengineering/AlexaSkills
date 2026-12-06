'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { chunkText, cleanForSpeech, escapeSsml, limitLength, splitSentences } = require('../src/speech');

test('cleanForSpeech entfernt Markdown, Links, Emojis und Listen', () => {
  const input = '## Heute\n- **Zahnarzt** um 10 Uhr 🦷\n- Treffen mit [Anna](https://example.com/anna) [1]\nMehr unter https://www.tagesschau.de/inland/artikel.html';
  const out = cleanForSpeech(input);
  assert.strictEqual(out, 'Heute. Zahnarzt um 10 Uhr. Treffen mit Anna. Mehr unter tagesschau.de');
});

test('cleanForSpeech macht aus Tabellen Sätze', () => {
  const out = cleanForSpeech('| Zeit | Termin |\n|---|---|\n| 10:00 | Zahnarzt |');
  assert.strictEqual(out, 'Zeit, Termin. 10:00, Zahnarzt');
});

test('splitSentences trennt nicht bei Abkürzungen und Ordinalzahlen', () => {
  const { sentences, rest } = splitSentences('Am 6. Dezember ist z. B. Nikolaus. Dr. Meier kommt um 10 Uhr. Und dann');
  assert.deepStrictEqual(sentences, ['Am 6. Dezember ist z. B. Nikolaus.', 'Dr. Meier kommt um 10 Uhr.']);
  assert.strictEqual(rest, ' Und dann');
});

test('splitSentences wartet beim Streaming auf Leerraum nach dem Satzzeichen', () => {
  assert.deepStrictEqual(splitSentences('Es sind 3.5').sentences, []);
  assert.deepStrictEqual(splitSentences('Fertig?! Ja').sentences, ['Fertig?!']);
});

test('chunkText bleibt unter der Grenze und trennt an Sätzen', () => {
  const text = 'Erster Satz ist hier. Zweiter Satz folgt sogleich. Dritter Satz beendet das.';
  const chunks = chunkText(text, 50);
  assert.ok(chunks.every((chunk) => chunk.length <= 50));
  assert.strictEqual(chunks.join(' '), text);
});

test('limitLength kürzt an einer Satzgrenze', () => {
  assert.strictEqual(limitLength('Eins zwei. Drei vier fünf sechs.', 15), 'Eins zwei.');
});

test('escapeSsml maskiert Sonderzeichen', () => {
  assert.strictEqual(escapeSsml('A & B <c> "d" \'e\''), 'A &amp; B &lt;c&gt; &quot;d&quot; &apos;e&apos;');
});
