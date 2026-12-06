'use strict';

// Alexa-hosted Skills laufen (Stand Ende 2026) weiterhin auf Node.js 16, und dort gibt es
// kein globales fetch. Das Anthropic-SDK und unsere REST-Aufrufe brauchen es, deshalb wird
// es hier aus undici nachgerüstet. Ab Node.js 18 passiert in dieser Datei nichts.

if (typeof globalThis.fetch !== 'function') {
  const undici = require('undici');
  globalThis.fetch = undici.fetch;
  if (typeof globalThis.Headers === 'undefined') globalThis.Headers = undici.Headers;
  if (typeof globalThis.Request === 'undefined') globalThis.Request = undici.Request;
  if (typeof globalThis.Response === 'undefined') globalThis.Response = undici.Response;
  if (typeof globalThis.FormData === 'undefined') globalThis.FormData = undici.FormData;
}

if (typeof globalThis.ReadableStream === 'undefined') {
  globalThis.ReadableStream = require('stream/web').ReadableStream;
}

if (typeof globalThis.Blob === 'undefined') {
  globalThis.Blob = require('buffer').Blob;
}
