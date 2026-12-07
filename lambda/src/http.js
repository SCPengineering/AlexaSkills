'use strict';

class HttpError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

function describeErrorBody(body) {
  if (!body) return '';
  if (typeof body === 'string') return body.slice(0, 300);
  if (body.error && typeof body.error === 'object' && body.error.message) return body.error.message;
  if (typeof body.error === 'string') return body.error;
  if (body.message) return body.message;
  return JSON.stringify(body).slice(0, 300);
}

/**
 * Kleiner JSON-Client über fetch mit hartem Timeout. Im Skill zählt jede Sekunde, deshalb
 * bricht jeder Aufruf nach timeoutMs ab, statt Alexas Zeitlimit zu reißen.
 */
class HttpClient {
  constructor({ fetchImpl } = {}) {
    this.fetchImpl = fetchImpl || ((...args) => globalThis.fetch(...args));
  }

  async request(url, { method = 'GET', headers = {}, body, rawBody, timeoutMs = 4000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    const finalHeaders = Object.assign({ Accept: 'application/json' }, headers);
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      finalHeaders['Content-Type'] = 'application/json';
    }
    let response;
    let text;
    try {
      response = await this.fetchImpl(url, { method, headers: finalHeaders, body: payload, signal: controller.signal });
      text = await response.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new TimeoutError(`Zeitüberschreitung nach ${timeoutMs} ms: ${method} ${new URL(url).host}`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = text;
      }
    }
    if (!response.ok) {
      const detail = describeErrorBody(data);
      throw new HttpError(response.status, `HTTP ${response.status}${detail ? `: ${detail}` : ''}`, data);
    }
    return data;
  }
}

module.exports = { HttpClient, HttpError, TimeoutError };
