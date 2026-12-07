'use strict';

/** Führt fn für alle Einträge aus, höchstens limit gleichzeitig. Reihenfolge der Ergebnisse bleibt. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) workers.push(worker());
  await Promise.all(workers);
  return results;
}

/** Wartet höchstens ms auf ein Promise; danach kommt fallback, das Promise läuft im Hintergrund weiter. */
function within(promise, ms, fallback) {
  let timer;
  const guarded = promise.catch(() => fallback);
  return Promise.race([
    guarded,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Zahl im deutschen Format für Sprache und CSV: 12,5 */
function germanNumber(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const fixed = Number(value).toFixed(digits);
  const trimmed = digits > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
  return trimmed.replace('.', ',');
}

module.exports = { clamp, germanNumber, mapLimit, within };
