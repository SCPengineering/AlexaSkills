'use strict';

const { HttpError } = require('./http');
const { PermissionRequiredError } = require('./errors');

const SCOPES = {
  reminders: 'alexa::alerts:reminders:skill:readwrite',
  timers: 'alexa::alerts:timers:skill:readwrite',
  givenName: 'alexa::profile:given_name:read',
  email: 'alexa::profile:email:read',
  address: 'alexa::devices:all:address:full:read',
};

/**
 * Zugriff auf Alexas REST-APIs (Progressive Response, Erinnerungen, Timer, Profil, Adresse,
 * Geräteeinstellungen) mit dem Token aus der laufenden Anfrage.
 */
class AlexaApi {
  constructor({ http, apiEndpoint, apiAccessToken, deviceId, requestId, locale }) {
    this.http = http;
    this.apiEndpoint = (apiEndpoint || 'https://api.eu.amazonalexa.com').replace(/\/$/, '');
    this.token = apiAccessToken;
    this.deviceId = deviceId;
    this.requestId = requestId;
    this.locale = locale || 'de-DE';
  }

  static fromRequestEnvelope(envelope, http) {
    const system = (envelope.context && envelope.context.System) || {};
    return new AlexaApi({
      http,
      apiEndpoint: system.apiEndpoint,
      apiAccessToken: system.apiAccessToken,
      deviceId: system.device && system.device.deviceId,
      requestId: envelope.request && envelope.request.requestId,
      locale: envelope.request && envelope.request.locale,
    });
  }

  async call(method, path, { body, timeoutMs = 3000, scope, label } = {}) {
    if (!this.token) throw new Error('Kein Alexa-API-Token in der Anfrage');
    try {
      return await this.http.request(`${this.apiEndpoint}${path}`, {
        method,
        body,
        timeoutMs,
        headers: { Authorization: `Bearer ${this.token}` },
      });
    } catch (err) {
      if (scope && err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        throw new PermissionRequiredError(scope, label);
      }
      throw err;
    }
  }

  /** Spricht Text, während der Skill noch an der eigentlichen Antwort arbeitet. */
  async speakProgressive(ssmlInner, timeoutMs = 1500) {
    await this.call('POST', '/v1/directives', {
      timeoutMs,
      body: {
        header: { requestId: this.requestId },
        directive: { type: 'VoicePlayer.Speak', speech: `<speak>${ssmlInner}</speak>` },
      },
    });
  }

  async getTimeZone() {
    if (!this.deviceId) return null;
    const result = await this.call('GET', `/v2/devices/${encodeURIComponent(this.deviceId)}/settings/System.timeZone`, { timeoutMs: 1500 });
    return typeof result === 'string' && result ? result : null;
  }

  async getGivenName() {
    return this.call('GET', '/v2/accounts/~current/settings/Profile.givenName', {
      timeoutMs: 1500,
      scope: SCOPES.givenName,
      label: 'Vorname',
    });
  }

  async getEmail() {
    return this.call('GET', '/v2/accounts/~current/settings/Profile.email', {
      timeoutMs: 1500,
      scope: SCOPES.email,
      label: 'E-Mail-Adresse',
    });
  }

  async getAddress() {
    if (!this.deviceId) return null;
    return this.call('GET', `/v1/devices/${encodeURIComponent(this.deviceId)}/settings/address`, {
      timeoutMs: 1500,
      scope: SCOPES.address,
      label: 'Geräteadresse',
    });
  }

  // Erinnerungen
  createReminder(body) {
    return this.call('POST', '/v1/alerts/reminders', { body, scope: SCOPES.reminders, label: 'Erinnerungen' });
  }

  listReminders() {
    return this.call('GET', '/v1/alerts/reminders', { scope: SCOPES.reminders, label: 'Erinnerungen' });
  }

  deleteReminder(alertToken) {
    return this.call('DELETE', `/v1/alerts/reminders/${encodeURIComponent(alertToken)}`, {
      scope: SCOPES.reminders,
      label: 'Erinnerungen',
    });
  }

  // Timer
  createTimer(body) {
    return this.call('POST', '/v1/alerts/timers', { body, scope: SCOPES.timers, label: 'Timer' });
  }

  listTimers() {
    return this.call('GET', '/v1/alerts/timers', { scope: SCOPES.timers, label: 'Timer' });
  }

  deleteTimer(id) {
    const path = id ? `/v1/alerts/timers/${encodeURIComponent(id)}` : '/v1/alerts/timers';
    return this.call('DELETE', path, { scope: SCOPES.timers, label: 'Timer' });
  }
}

module.exports = { AlexaApi, SCOPES };
