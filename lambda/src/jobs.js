'use strict';

const crypto = require('crypto');
const { ServiceError } = require('./errors');
const { localIso } = require('./time');
const { buildReport } = require('./smarthome/energy');
const { helpers: mailHelpers } = require('./tools/mail');

// Aufträge, die nach dem Gespräch erledigt werden, etwa "miss drei Stunden lang den Strom und
// schick mir die Datei". Ein Skill läuft nur, solange jemand mit Alexa spricht. Damit die Mail
// trotzdem pünktlich kommt, plant ein kleiner Helfer (Google Apps Script, siehe helper/) den
// Auftrag und weckt den Skill zur richtigen Zeit über Alexas Skill Messaging. Ohne Helfer
// erinnert Alexa zur Endzeit, und Claude verschickt die Datei beim nächsten Gespräch.

const MAX_JOBS = 20;
const KEEP_DONE_MS = 7 * 24 * 3600 * 1000;
// Tuya schreibt Meldungen mit kurzer Verzögerung ins Protokoll.
const DELIVERY_DELAY_MS = 2 * 60 * 1000;

function newJobId() {
  return `a${Date.now().toString(36).slice(-5)}${crypto.randomBytes(2).toString('hex')}`;
}

function jobsOf(profile) {
  if (!Array.isArray(profile.jobs)) profile.jobs = [];
  return profile.jobs;
}

function pruneJobs(profile, now) {
  const jobs = jobsOf(profile);
  const kept = jobs.filter((job) => job.status === 'geplant' || now - (job.erledigt || job.erstellt || 0) < KEEP_DONE_MS);
  profile.jobs = kept.slice(-MAX_JOBS);
  return profile.jobs;
}

function findJob(profile, id) {
  return jobsOf(profile).find((job) => job.id === id) || null;
}

function clock(ms, timeZone) {
  return localIso(new Date(ms), timeZone).slice(11, 16);
}

/** Zeile für den Systemprompt ("Offene Aufträge"). */
function describeJob(job, timeZone, now) {
  const window = `${clock(job.von, timeZone)} bis ${clock(job.bis, timeZone)} Uhr`;
  let state;
  if (job.status === 'geplant' && now < job.bis) state = `läuft noch, Versand ${job.versand === 'automatisch' ? 'automatisch per Mail' : 'nach Ende (Erinnerung)'}`;
  else if (job.status === 'geplant') state = 'fertig, aber noch nicht verschickt';
  else if (job.status === 'fehler') state = `Versand fehlgeschlagen (${job.fehler || 'unbekannt'})`;
  else return null;
  return `- ${job.id}: Strommessung ${job.name}, ${window}: ${state}`;
}

function openJobLines(profile, timeZone, now) {
  return jobsOf(profile)
    .map((job) => describeJob(job, timeZone, now))
    .filter(Boolean);
}

/** Client für den Helfer (Google-Apps-Script-Web-App). */
class HelperClient {
  constructor({ http, url, secret }) {
    this.http = http;
    this.url = url;
    this.secret = secret;
  }

  get configured() {
    return Boolean(this.url && this.secret);
  }

  async call(action, payload, timeoutMs = 4000) {
    const data = await this.http.request(this.url, { method: 'POST', body: Object.assign({ secret: this.secret, action }, payload), timeoutMs });
    if (!data || data.ok !== true) throw new ServiceError(`Der Helfer meldet: ${(data && data.error) || 'keine Antwort'}`);
    return data;
  }

  schedule({ id, at, userId, data }, timeoutMs) {
    return this.call('schedule', { job: { id, at, userId, data } }, timeoutMs);
  }

  cancel(id) {
    return this.call('cancel', { id }, 2500);
  }
}

async function reportRecipient({ config, profile, google }) {
  if (config.reportEmail) return config.reportEmail;
  if (profile.email) return profile.email;
  const info = await google.getProfile();
  if (!info || !info.emailAddress) throw new ServiceError('Ich kenne die eigene Mailadresse nicht (REPORT_EMAIL als Umgebungsvariable setzen)');
  profile.email = info.emailAddress;
  return profile.email;
}

/**
 * Erstellt den Strombericht und schickt ihn per Gmail. ctx.deadline begrenzt das Laden der
 * Messwerte; reicht die Zeit nicht, gibt es eine klare Meldung statt einer lückenhaften Datei.
 */
async function sendEnergyReport({ device, adapter, from, to, intervalSec, recipient, ctx }) {
  const history = await adapter.powerHistory(device, from, to, { deadline: ctx.deadline });
  if (history.truncated) {
    throw new ServiceError(
      `${device.name} hat in dem Zeitraum so viele Werte gemeldet, dass sie nicht in der kurzen Zeit geladen werden konnten, die Alexa einem Skill lässt. Mit einem kürzeren Zeitraum geht es.`,
    );
  }
  const report = buildReport({
    deviceName: device.name,
    history,
    from,
    to,
    intervalSec,
    timeZone: ctx.timeZone,
    pricePerKwh: ctx.config.electricityPrice,
  });
  if (recipient) {
    const raw = mailHelpers.buildMimeWithAttachments({
      to: recipient,
      subject: report.subject,
      body: report.text,
      attachments: [{ filename: report.filename, mimeType: 'text/csv', content: report.csv }],
    });
    await ctx.google.sendMessage(raw);
  }
  return report;
}

/**
 * Führt einen fälligen Auftrag aus (aus dem Gespräch oder per Skill Messaging).
 * ctx braucht smartHome, google, config, profile, timeZone und deadline.
 */
async function runJob(job, ctx) {
  const { devices } = await ctx.smartHome.devices();
  const device = devices.find((d) => d.id === job.geraet);
  if (!device) throw new ServiceError(`Das Gerät ${job.name} gibt es nicht mehr`);
  const adapter = ctx.smartHome.adapterOf(device);
  const recipient = job.an || (await reportRecipient({ config: ctx.config, profile: ctx.profile, google: ctx.google }));
  const report = await sendEnergyReport({ device, adapter, from: job.von, to: job.bis, intervalSec: job.intervall || 60, recipient, ctx });
  job.status = 'gesendet';
  job.erledigt = Date.now();
  job.an = recipient;
  return { report, recipient };
}

module.exports = {
  DELIVERY_DELAY_MS,
  HelperClient,
  describeJob,
  findJob,
  jobsOf,
  newJobId,
  openJobLines,
  pruneJobs,
  reportRecipient,
  runJob,
  sendEnergyReport,
};
