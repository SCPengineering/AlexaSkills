'use strict';

const crypto = require('crypto');
const { ServiceError } = require('../errors');

// Tuya Cloud (IoT Platform, "Cloud Development"). Jede Anfrage wird mit HMAC-SHA256 signiert:
//   sign = HMAC(client_id + access_token + t + nonce + stringToSign, secret), in Großbuchstaben
//   stringToSign = METHODE \n SHA256(Body) \n signierte Header \n Pfad?sortierte Query
// Beim Token-Abruf fehlt access_token. Quelle: Tuya-Doku "Sign Requests for Cloud Authorization".

const REGIONS = {
  eu: 'https://openapi.tuyaeu.com', // Mitteleuropa, für Deutschland üblich
  weu: 'https://openapi-weaz.tuyaeu.com', // Westeuropa
  us: 'https://openapi.tuyaus.com',
  eus: 'https://openapi-ueaz.tuyaus.com',
  cn: 'https://openapi.tuyacn.com',
  in: 'https://openapi.tuyain.com',
};

const TOKEN_CACHE = new Map();

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sortedKeys(query) {
  return Object.keys(query || {})
    .filter((key) => query[key] !== undefined && query[key] !== null && query[key] !== '')
    .sort();
}

/** Pfad mit Query wie er signiert wird: sortiert und nicht URL-kodiert. */
function signedPath(path, query) {
  const keys = sortedKeys(query);
  return keys.length ? `${path}?${keys.map((key) => `${key}=${query[key]}`).join('&')}` : path;
}

function requestPath(path, query) {
  const keys = sortedKeys(query);
  return keys.length ? `${path}?${keys.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(query[key])}`).join('&')}` : path;
}

function sign({ clientId, secret, accessToken = '', t, nonce = '', method, body = '', url, signedHeaders = '' }) {
  const stringToSign = [method, sha256(body), signedHeaders, url].join('\n');
  return crypto
    .createHmac('sha256', secret)
    .update(clientId + accessToken + t + nonce + stringToSign, 'utf8')
    .digest('hex')
    .toUpperCase();
}

const ERROR_TEXTS = {
  1001: 'Tuya kennt diese Zugangsdaten nicht (TUYA_ACCESS_ID und TUYA_ACCESS_SECRET prüfen)',
  1004: 'Tuya lehnt die Signatur ab (TUYA_ACCESS_SECRET prüfen)',
  1013: 'Tuya lehnt die Uhrzeit der Anfrage ab',
  1106: 'Tuya verweigert den Zugriff. Ist das App-Konto im Cloud-Projekt verknüpft und das richtige Rechenzentrum gewählt?',
  1108: 'Diese Tuya-Funktion gibt es so nicht',
  2001: 'Das Gerät ist offline',
  2008: 'Das Gerät unterstützt diesen Befehl oder Wert nicht',
  2017: 'Das Gerät gehört nicht zu diesem Konto',
  28841105:
    'Dem Tuya-Cloud-Projekt fehlt ein API-Dienst. Auf platform.tuya.com im Projekt unter Service API "IoT Core", "Authorization Token Management" und "Smart Home Basic Service" hinzufügen',
};

function describeTuyaError(code, msg) {
  const known = ERROR_TEXTS[code];
  if (known) return known;
  if (String(code).startsWith('288410')) {
    return 'Das Tuya-Cloud-Projekt darf das gerade nicht: Vermutlich ist die kostenlose Testphase von "IoT Core" abgelaufen oder der Dienst nicht abonniert. Verlängern geht auf platform.tuya.com unter Cloud > Projekt';
  }
  return `Tuya meldet Fehler ${code}${msg ? `: ${msg}` : ''}`;
}

class TuyaError extends ServiceError {
  constructor(code, msg) {
    super(describeTuyaError(code, msg));
    this.name = 'TuyaError';
    this.code = code;
    this.tuyaMessage = msg;
  }
}

class TuyaClient {
  constructor({ http, clientId, secret, region = 'eu', baseUrl, now = () => Date.now() }) {
    this.http = http;
    this.clientId = clientId;
    this.secret = secret;
    this.baseUrl = (baseUrl || REGIONS[String(region || 'eu').toLowerCase()] || region).replace(/\/$/, '');
    this.now = now;
    this.cacheKey = `${this.baseUrl}|${clientId}`;
  }

  get configured() {
    return Boolean(this.clientId && this.secret);
  }

  invalidateToken() {
    TOKEN_CACHE.delete(this.cacheKey);
  }

  async token() {
    const cached = TOKEN_CACHE.get(this.cacheKey);
    if (cached && cached.expiresAt > this.now() + 60000) return cached;
    const t = String(this.now());
    const url = '/v1.0/token?grant_type=1';
    const headers = {
      client_id: this.clientId,
      t,
      sign_method: 'HMAC-SHA256',
      sign: sign({ clientId: this.clientId, secret: this.secret, t, method: 'GET', url }),
    };
    const data = await this.http.request(`${this.baseUrl}${url}`, { method: 'GET', headers, timeoutMs: 3000 });
    if (!data || data.success === false || !data.result) {
      throw new TuyaError(data && data.code, data && data.msg);
    }
    const entry = {
      accessToken: data.result.access_token,
      uid: data.result.uid,
      expiresAt: this.now() + Number(data.result.expire_time || 7200) * 1000,
    };
    TOKEN_CACHE.set(this.cacheKey, entry);
    return entry;
  }

  /** Signierte Anfrage. Gibt data.result zurück oder wirft TuyaError. */
  async request(method, path, { query, body, timeoutMs = 3500, retry = true } = {}) {
    const { accessToken } = await this.token();
    const t = String(this.now());
    const bodyText = body === undefined ? '' : JSON.stringify(body);
    const headers = {
      client_id: this.clientId,
      access_token: accessToken,
      t,
      sign_method: 'HMAC-SHA256',
      sign: sign({ clientId: this.clientId, secret: this.secret, accessToken, t, method, body: bodyText, url: signedPath(path, query) }),
    };
    if (bodyText) headers['Content-Type'] = 'application/json';
    const data = await this.http.request(`${this.baseUrl}${requestPath(path, query)}`, {
      method,
      headers,
      rawBody: bodyText || undefined,
      timeoutMs,
    });
    if (data && data.success === false) {
      if (retry && (data.code === 1010 || data.code === 1011 || /token invalid|token expired/i.test(data.msg || ''))) {
        this.invalidateToken();
        return this.request(method, path, { query, body, timeoutMs, retry: false });
      }
      throw new TuyaError(data.code, data.msg);
    }
    return data ? data.result : null;
  }
}

module.exports = { REGIONS, TuyaClient, TuyaError, describeTuyaError, sign, signedPath, _tokenCache: TOKEN_CACHE };
