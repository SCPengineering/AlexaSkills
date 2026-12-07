'use strict';

const { HttpError } = require('./http');
const { AccountLinkRequiredError } = require('./errors');

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CALENDAR = 'https://www.googleapis.com/calendar/v3';
const TASKS = 'https://tasks.googleapis.com/tasks/v1';
const PEOPLE = 'https://people.googleapis.com/v1';

function query(params) {
  const parts = [];
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function googleReason(body) {
  const error = body && body.error;
  if (!error || typeof error !== 'object') return '';
  const details = []
    .concat(error.errors || [])
    .map((e) => e && e.reason)
    .concat((error.details || []).map((d) => d && d.reason))
    .filter(Boolean);
  return details.join(',');
}

/**
 * Google-Zugriff mit dem OAuth-Token aus der Alexa-Kontoverknüpfung
 * (context.System.user.accessToken). Alexa erneuert das Token selbst.
 */
class GoogleApi {
  constructor({ http, accessToken }) {
    this.http = http;
    this.token = accessToken || '';
  }

  get linked() {
    return Boolean(this.token);
  }

  async call(method, url, { body, rawBody, headers, timeoutMs = 3500 } = {}) {
    if (!this.token) throw new AccountLinkRequiredError();
    try {
      return await this.http.request(url, {
        method,
        body,
        rawBody,
        timeoutMs,
        headers: Object.assign({ Authorization: `Bearer ${this.token}` }, headers || {}),
      });
    } catch (err) {
      if (err instanceof HttpError) {
        const reason = googleReason(err.body);
        if (err.status === 401) {
          throw new AccountLinkRequiredError('Die Google-Anmeldung ist abgelaufen oder ungültig');
        }
        if (err.status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(reason)) {
          throw new AccountLinkRequiredError('Für diese Funktion fehlt eine Google-Freigabe (Konto neu verknüpfen und alle Häkchen setzen)');
        }
        if (err.status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(reason)) {
          const api = url.includes('gmail') ? 'Gmail' : url.includes('calendar') ? 'Google Calendar' : url.includes('tasks') ? 'Google Tasks' : 'People';
          throw new Error(`Die ${api} API ist im Google-Cloud-Projekt nicht aktiviert`);
        }
      }
      throw err;
    }
  }

  // Gmail
  listMessages({ q, maxResults = 10 }) {
    return this.call('GET', `${GMAIL}/messages${query({ q, maxResults })}`);
  }

  getMessage(id, { format = 'metadata', metadataHeaders } = {}) {
    return this.call('GET', `${GMAIL}/messages/${encodeURIComponent(id)}${query({ format, metadataHeaders })}`);
  }

  batchModify({ ids, addLabelIds, removeLabelIds }) {
    return this.call('POST', `${GMAIL}/messages/batchModify`, { body: { ids, addLabelIds, removeLabelIds } });
  }

  trashMessage(id) {
    return this.call('POST', `${GMAIL}/messages/${encodeURIComponent(id)}/trash`);
  }

  createDraft({ raw, threadId }) {
    const message = threadId ? { raw, threadId } : { raw };
    return this.call('POST', `${GMAIL}/drafts`, { body: { message } });
  }

  sendDraft(id) {
    return this.call('POST', `${GMAIL}/drafts/send`, { body: { id }, timeoutMs: 5000 });
  }

  /** Sendet eine fertige Mail sofort (nur für Berichte an den Nutzer selbst). */
  sendMessage(raw) {
    return this.call('POST', `${GMAIL}/messages/send`, { body: { raw }, timeoutMs: 5000 });
  }

  getProfile() {
    return this.call('GET', `${GMAIL}/profile`);
  }

  // Kalender
  listCalendars() {
    return this.call('GET', `${CALENDAR}/users/me/calendarList${query({ minAccessRole: 'reader', maxResults: 100 })}`);
  }

  listEvents(calendarId, params) {
    return this.call('GET', `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events${query(params)}`);
  }

  getEvent(calendarId, eventId) {
    return this.call('GET', `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  }

  insertEvent(calendarId, body) {
    return this.call('POST', `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events`, { body });
  }

  patchEvent(calendarId, eventId, body) {
    return this.call('PATCH', `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { body });
  }

  deleteEvent(calendarId, eventId) {
    return this.call('DELETE', `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  }

  // Google Aufgaben
  listTaskLists() {
    return this.call('GET', `${TASKS}/users/@me/lists${query({ maxResults: 100 })}`);
  }

  createTaskList(title) {
    return this.call('POST', `${TASKS}/users/@me/lists`, { body: { title } });
  }

  listTasks(listId, { showCompleted = false, maxResults = 100 } = {}) {
    return this.call('GET', `${TASKS}/lists/${encodeURIComponent(listId)}/tasks${query({ showCompleted, showHidden: false, maxResults })}`);
  }

  insertTask(listId, body) {
    return this.call('POST', `${TASKS}/lists/${encodeURIComponent(listId)}/tasks`, { body });
  }

  patchTask(listId, taskId, body) {
    return this.call('PATCH', `${TASKS}/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, { body });
  }

  // Kontakte
  searchContacts(q) {
    return this.call('GET', `${PEOPLE}/people:searchContacts${query({ query: q, readMask: 'names,emailAddresses,phoneNumbers', pageSize: 10 })}`);
  }

  searchOtherContacts(q) {
    return this.call('GET', `${PEOPLE}/otherContacts:search${query({ query: q, readMask: 'names,emailAddresses,phoneNumbers', pageSize: 10 })}`);
  }
}

module.exports = { GoogleApi };
