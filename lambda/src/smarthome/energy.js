'use strict';

const { describeNow, localIso } = require('../time');
const { germanNumber } = require('./util');

// Stromverlauf: Geräte melden ihre Leistung nur, wenn sie sich ändert. Zwischen zwei Meldungen
// gilt also der letzte Wert (Treppenfunktion). Daraus werden Minutenwerte (zeitgewichteter
// Mittelwert je Intervall), der Verbrauch und eine CSV-Datei für Excel.

/** Zeitgewichtete Mittelwerte je Intervall. points: [{ t, w }] aufsteigend, before: { w } | null. */
function resample({ points, before, from, to, intervalSec = 60 }) {
  const step = Math.max(10, intervalSec) * 1000;
  const rows = [];
  let index = 0;
  let current = before && Number.isFinite(before.w) ? before.w : null;
  // Meldungen vor dem Zeitraum überspringen, ihr letzter Wert gilt ab Beginn.
  while (index < points.length && points[index].t <= from) {
    current = points[index].w;
    index += 1;
  }
  for (let start = from; start < to; start += step) {
    const end = Math.min(to, start + step);
    let t = start;
    let sum = 0;
    let covered = 0;
    while (index < points.length && points[index].t < end) {
      const point = points[index];
      if (current !== null && point.t > t) {
        sum += current * (point.t - t);
        covered += point.t - t;
      }
      t = Math.max(t, point.t);
      current = point.w;
      index += 1;
    }
    if (current !== null && end > t) {
      sum += current * (end - t);
      covered += end - t;
    }
    rows.push({ t: start, end, avg: covered ? sum / covered : null, wattMs: sum, covered });
  }
  return rows;
}

function summarize(rows, points, { from, to, before }) {
  const covered = rows.reduce((acc, row) => acc + row.covered, 0);
  const wattMs = rows.reduce((acc, row) => acc + row.wattMs, 0);
  const inside = points.filter((p) => p.t >= from && p.t <= to).map((p) => p.w);
  if (before && Number.isFinite(before.w)) inside.push(before.w);
  const averages = rows.map((row) => row.avg).filter((v) => v !== null);
  return {
    averageW: covered ? wattMs / covered : null,
    peakW: inside.length ? Math.max(...inside) : null,
    minW: averages.length ? Math.min(...averages) : null,
    energyKwh: wattMs / 3.6e9,
    coverage: (to - from) > 0 ? covered / (to - from) : 0,
    reports: points.filter((p) => p.t >= from && p.t <= to).length,
  };
}

/** CSV für Excel mit deutschen Einstellungen: Semikolon, Dezimalkomma, UTF-8 mit BOM. */
function toCsv(rows, timeZone) {
  const lines = ['Zeit;Leistung (W);Energie seit Beginn (Wh)'];
  let wattMs = 0;
  for (const row of rows) {
    wattMs += row.wattMs;
    const time = localIso(new Date(row.t), timeZone).replace('T', ' ');
    lines.push(`${time};${row.avg === null ? '' : germanNumber(row.avg, 1)};${germanNumber(wattMs / 3.6e6, 2)}`);
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

function clock(date, timeZone) {
  return localIso(date, timeZone).slice(11, 16);
}

/** Kurzbeschreibung des Zeitraums: "6.12. 20:00 bis 23:00 Uhr". */
function describeRange(from, to, timeZone) {
  const a = localIso(new Date(from), timeZone);
  const b = localIso(new Date(to), timeZone);
  const day = (iso) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`;
  if (a.slice(0, 10) === b.slice(0, 10)) return `${day(a)} ${clock(new Date(from), timeZone)} bis ${clock(new Date(to), timeZone)} Uhr`;
  return `${day(a)} ${clock(new Date(from), timeZone)} Uhr bis ${day(b)} ${clock(new Date(to), timeZone)} Uhr`;
}

/** Bericht für Werkzeugergebnis und Mail. */
function buildReport({ deviceName, history, from, to, intervalSec = 60, timeZone, pricePerKwh }) {
  const rows = resample({ points: history.points, before: history.before, from, to, intervalSec });
  const stats = summarize(rows, history.points, { from, to, before: history.before });
  const kwh = history.deviceEnergyKwh !== null && history.deviceEnergyKwh !== undefined && stats.coverage < 0.5 ? history.deviceEnergyKwh : stats.energyKwh;
  const cost = pricePerKwh ? kwh * pricePerKwh : null;
  const summary = {
    geraet: deviceName,
    zeitraum: describeRange(from, to, timeZone),
    durchschnitt_watt: stats.averageW === null ? null : Math.round(stats.averageW * 10) / 10,
    spitze_watt: stats.peakW === null ? null : Math.round(stats.peakW * 10) / 10,
    verbrauch_kwh: Math.round(kwh * 1000) / 1000,
    meldungen_des_geraets: stats.reports,
    datenpunkte: rows.length,
    intervall_sekunden: intervalSec,
  };
  if (history.deviceEnergyKwh !== null && history.deviceEnergyKwh !== undefined) summary.verbrauch_laut_geraet_kwh = Math.round(history.deviceEnergyKwh * 1000) / 1000;
  if (cost !== null) summary.kosten_euro = Math.round(cost * 100) / 100;
  if (stats.coverage < 0.95) summary.hinweis = stats.coverage === 0 ? 'Für diesen Zeitraum liegen keine Messwerte vor.' : 'Am Anfang des Zeitraums fehlen Messwerte; die Datei lässt diese Minuten leer.';

  const lines = [
    `Strommessung: ${deviceName}`,
    `Zeitraum: ${describeNow(new Date(from), timeZone)} bis ${describeRange(from, to, timeZone).split(' bis ')[1]}`,
    '',
    `Durchschnitt: ${summary.durchschnitt_watt === null ? '–' : `${germanNumber(summary.durchschnitt_watt)} W`}`,
    `Spitze: ${summary.spitze_watt === null ? '–' : `${germanNumber(summary.spitze_watt)} W`}`,
    `Verbrauch: ${germanNumber(summary.verbrauch_kwh, 3)} kWh${summary.verbrauch_laut_geraet_kwh !== undefined ? ` (vom Gerät selbst gezählt: ${germanNumber(summary.verbrauch_laut_geraet_kwh, 3)} kWh)` : ''}`,
  ];
  if (cost !== null) {
    const amount = cost < 0.01 ? 'unter einem Cent' : `etwa ${germanNumber(summary.kosten_euro, 2)} Euro`;
    lines.push(`Kosten: ${amount} (${germanNumber(pricePerKwh * 100, 1)} Cent je kWh)`);
  }
  lines.push(
    '',
    `Die Datei enthält ${rows.length} Werte im Abstand von ${intervalSec >= 60 ? `${germanNumber(intervalSec / 60, 1)} Minute${intervalSec === 60 ? '' : 'n'}` : `${intervalSec} Sekunden`}: jeweils die mittlere Leistung im Intervall und den Verbrauch seit Beginn.`,
    `Grundlage sind ${stats.reports} Meldungen des Geräts. Es meldet seine Leistung, wenn sie sich ändert; dazwischen gilt der letzte Wert.`,
  );
  if (summary.hinweis) lines.push(summary.hinweis);
  lines.push('', 'Gesendet von Claude über deinen Alexa-Skill.');

  const safeName =
    deviceName
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'Geraet';
  const stamp = localIso(new Date(from), timeZone).replace(/[-:]/g, '').replace('T', '_');
  return {
    summary,
    csv: toCsv(rows, timeZone),
    filename: `Strom_${safeName}_${stamp}.csv`,
    subject: `Strommessung ${deviceName}, ${describeRange(from, to, timeZone)}`,
    text: lines.join('\n'),
  };
}

module.exports = { buildReport, describeRange, resample, summarize, toCsv };
