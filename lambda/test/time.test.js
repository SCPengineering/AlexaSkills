'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { addDays, describeNow, localDate, localIso, parseDateInput, rfc3339, zonedToUtc } = require('../src/time');

const TZ = 'Europe/Berlin';

test('zonedToUtc rechnet Winter- und Sommerzeit richtig', () => {
  assert.strictEqual(zonedToUtc('2026-12-07T10:00', TZ).toISOString(), '2026-12-07T09:00:00.000Z');
  assert.strictEqual(zonedToUtc('2026-07-07T10:00', TZ).toISOString(), '2026-07-07T08:00:00.000Z');
});

test('zonedToUtc um die Zeitumstellung herum', () => {
  // 29. März 2026: 02:00 wird zu 03:00 (Sommerzeit beginnt)
  assert.strictEqual(zonedToUtc('2026-03-29T01:30', TZ).toISOString(), '2026-03-29T00:30:00.000Z');
  assert.strictEqual(zonedToUtc('2026-03-29T03:30', TZ).toISOString(), '2026-03-29T01:30:00.000Z');
});

test('parseDateInput versteht Datum, Ortszeit und ISO mit Offset', () => {
  const day = parseDateInput('2026-12-24', TZ);
  assert.strictEqual(day.hasTime, false);
  assert.strictEqual(localDate(day.date, TZ), '2026-12-24');
  const local = parseDateInput('2026-12-24T18:30', TZ);
  assert.strictEqual(local.hasTime, true);
  assert.strictEqual(localIso(local.date, TZ), '2026-12-24T18:30');
  const iso = parseDateInput('2026-12-24T18:30:00Z', TZ);
  assert.strictEqual(localIso(iso.date, TZ), '2026-12-24T19:30');
  assert.strictEqual(parseDateInput('morgen', TZ), null);
});

test('rfc3339 enthält den Offset der Zeitzone', () => {
  assert.strictEqual(rfc3339(new Date('2026-12-07T09:00:00Z'), TZ), '2026-12-07T10:00:00+01:00');
  assert.strictEqual(rfc3339(new Date('2026-07-07T08:00:00Z'), TZ), '2026-07-07T10:00:00+02:00');
});

test('addDays über Monats- und Jahresgrenzen', () => {
  assert.strictEqual(addDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(addDays('2026-03-01', -1), '2026-02-28');
});

test('describeNow klingt gesprochen', () => {
  assert.strictEqual(describeNow(new Date('2026-12-06T17:24:00Z'), TZ), 'Sonntag, 6. Dezember 2026, 18:24 Uhr');
});
