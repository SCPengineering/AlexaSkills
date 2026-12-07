'use strict';

const { chunkText, cleanForSpeech, escapeSsml } = require('./speech');

// Grenzen der Progressive Response API: höchstens fünf Ansagen pro Anfrage und 600 Zeichen
// pro Ansage (einschließlich <speak>-Tags).
const MAX_DIRECTIVES = 5;
const MAX_SSML_CHARS = 600;

function toSsmlChunks(text) {
  let limit = MAX_SSML_CHARS - 40;
  for (;;) {
    const chunks = chunkText(text, limit);
    if (chunks.every((chunk) => `<speak>${escapeSsml(chunk)}</speak>`.length <= MAX_SSML_CHARS) || limit < 100) {
      return chunks;
    }
    limit -= 80;
  }
}

/**
 * Spricht Zwischenansagen, während Claude noch arbeitet: Füllsätze ("Moment."), Ansagen zu
 * laufenden Werkzeugen und fertige Sätze einer langen Antwort ("speak as you go").
 *
 * Ansagen gehen strikt nacheinander raus, damit die Reihenfolge stimmt. Was als Teil der Antwort
 * nicht rechtzeitig gesprochen werden konnte, liefert flush() zurück; es gehört dann an den Anfang
 * der finalen Antwort. Füllsätze dürfen verloren gehen.
 */
class ProgressiveSpeaker {
  constructor({ alexa, enabled = true, log, deadline }) {
    this.alexa = alexa;
    this.enabled = Boolean(enabled && alexa && alexa.token && alexa.requestId);
    this.log = log;
    this.deadline = deadline || Date.now() + 7000;
    this.items = [];
    this.chain = Promise.resolve();
    this.broken = false;
    this.closed = false;
    this.lastScheduledAt = 0;
  }

  remaining() {
    return this.enabled && !this.broken && !this.closed ? MAX_DIRECTIVES - this.items.length : 0;
  }

  canSpeak(count = 1) {
    return this.remaining() >= count;
  }

  get hasSpoken() {
    return this.items.length > 0;
  }

  /** Teile der Antwort, die Alexa schon gesprochen hat (für Wiederholen und Verlauf). */
  get deliveredAnswer() {
    return this.items
      .filter((item) => item.kind === 'answer' && item.done)
      .map((item) => item.text)
      .join(' ');
  }

  /**
   * Plant eine Ansage ein. kind: 'filler' oder 'answer'. Gibt false zurück, wenn dafür keine
   * Ansage mehr frei ist; dann muss der Text in die finale Antwort.
   */
  say(text, { kind = 'filler' } = {}) {
    const clean = cleanForSpeech(text);
    if (!clean) return true;
    const chunks = toSsmlChunks(clean);
    if (!this.canSpeak(chunks.length)) return false;
    this.lastScheduledAt = Date.now();
    for (const chunk of chunks) {
      const item = { kind, text: chunk, done: false };
      this.items.push(item);
      this.chain = this.chain.then(() => this.send(item));
    }
    return true;
  }

  async send(item) {
    if (this.closed || this.broken) return;
    const timeoutMs = Math.max(300, Math.min(1500, this.deadline - Date.now()));
    try {
      await this.alexa.speakProgressive(escapeSsml(item.text), timeoutMs);
      item.done = true;
    } catch (err) {
      // Danach nichts mehr senden, sonst gerät die Reihenfolge durcheinander.
      this.broken = true;
      if (this.log) this.log.warn(`Zwischenansage fehlgeschlagen: ${err.message}`);
    }
  }

  /**
   * Wartet höchstens timeoutMs auf ausstehende Ansagen und schließt den Sprecher. Gibt den
   * Antworttext zurück, der nicht gesprochen wurde und in die finale Antwort gehört.
   */
  async flush(timeoutMs) {
    if (this.items.length) {
      let timer;
      await Promise.race([
        this.chain,
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs));
        }),
      ]);
      clearTimeout(timer);
    }
    this.closed = true;
    return this.items
      .filter((item) => item.kind === 'answer' && !item.done)
      .map((item) => item.text)
      .join(' ');
  }
}

module.exports = { MAX_DIRECTIVES, ProgressiveSpeaker };
