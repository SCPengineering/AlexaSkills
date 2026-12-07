'use strict';

// Findet Smart-Home-Geräte zu dem, was der Nutzer sagt: "Stehlampe", "Licht im Wohnzimmer",
// "Wohnzimmerlicht", "alle Lichter", "Steckdose Kaffeemaschine". Die Namen stammen aus der
// Tuya- bzw. Home-Assistant-App, deshalb wird großzügig verglichen (Umlaute, zusammengesetzte
// Wörter, Endungen). Mehrdeutiges wird nicht geraten, sondern als Rückfrage zurückgegeben.

const TYPE_WORDS = {
  licht: ['licht', 'lichter', 'lampe', 'lampen', 'leuchte', 'leuchten', 'beleuchtung', 'birne', 'birnen', 'gluehbirne', 'gluehbirnen', 'strahler', 'spot', 'spots', 'lichterkette', 'ledstreifen', 'lichtstreifen'],
  steckdose: ['steckdose', 'steckdosen', 'stecker', 'zwischenstecker', 'steckdosenleiste', 'mehrfachsteckdose'],
  schalter: ['schalter', 'lichtschalter', 'wandschalter'],
  rollladen: ['rollladen', 'rolladen', 'rolllaeden', 'rollaeden', 'rollo', 'rollos', 'jalousie', 'jalousien', 'markise', 'markisen', 'vorhang', 'vorhaenge', 'gardine', 'gardinen'],
  heizung: ['heizung', 'heizungen', 'thermostat', 'thermostate', 'heizkoerper', 'heizkoerperthermostat'],
  klima: ['klima', 'klimaanlage', 'klimageraet'],
  ventilator: ['ventilator', 'ventilatoren', 'luefter'],
  sensor: ['sensor', 'sensoren', 'thermometer', 'messgeraet'],
  szene: ['szene', 'szenen', 'routine', 'routinen'],
  staubsauger: ['staubsauger', 'saugroboter', 'wischroboter'],
  alexa: ['echo', 'alexa', 'lautsprecher'],
};

// Mehrzahl meint mehrere Geräte ("alle Lichter", "die Rollläden").
const PLURAL_WORDS = new Set([
  'lichter', 'lampen', 'leuchten', 'birnen', 'gluehbirnen', 'spots', 'steckdosen', 'rolllaeden', 'rollaeden', 'rollos', 'jalousien',
  'markisen', 'vorhaenge', 'gardinen', 'heizungen', 'thermostate', 'ventilatoren', 'sensoren', 'szenen',
]);
// "Das Licht im Wohnzimmer" meint alle Lampen dort, "das Licht" allein ist aber offen.
const MASS_WORDS = new Set(['licht', 'beleuchtung']);
const GROUP_WORDS = new Set(['alle', 'alles', 'saemtliche', 'ueberall', 'ganze', 'ganzen', 'gesamte', 'gesamten', 'komplette']);
const STOP_WORDS = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'im', 'in', 'ins', 'am', 'an', 'auf', 'aus', 'vom', 'von', 'zum', 'zur', 'bei', 'beim',
  'mein', 'meine', 'meinen', 'meinem', 'meiner', 'unser', 'unsere', 'unseren', 'unserem', 'bitte', 'mal', 'ein', 'eine', 'einen',
  'einem', 'und', 'mit', 'fuer', 'the', 'raum', 'zimmer', 'geraet', 'geraete',
]);

const WORD_TO_TYPE = new Map();
for (const [type, words] of Object.entries(TYPE_WORDS)) {
  for (const word of words) WORD_TO_TYPE.set(word, type);
}
// Längste Wörter zuerst, damit "steckdosenleiste" vor "steckdose" greift.
const SUFFIX_WORDS = Array.from(WORD_TO_TYPE.keys())
  .filter((word) => word.length >= 4)
  .sort((a, b) => b.length - a.length);

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compact(text) {
  return normalize(text).replace(/ /g, '');
}

/** Wortstämme für den Vergleich: "kuechen" -> "kueche", "schlafzimmers" -> "schlafzimmer". */
function stems(token) {
  const out = [token];
  for (const suffix of ['en', 'n', 's', 'e', 'er']) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) out.push(token.slice(0, -suffix.length));
  }
  return out;
}

/**
 * Zerlegt die Anfrage in Suchwörter, Gerätearten und Hinweise auf "alle".
 * "Wohnzimmerlicht" ergibt das Suchwort "wohnzimmer" und die Art "licht".
 */
function parseQuery(query) {
  const words = normalize(query).split(' ').filter(Boolean);
  const terms = [];
  const types = new Set();
  const typeWords = [];
  let group = false;
  let mass = false;
  for (const word of words) {
    if (GROUP_WORDS.has(word)) {
      group = true;
      continue;
    }
    if (STOP_WORDS.has(word)) continue;
    if (WORD_TO_TYPE.has(word)) {
      types.add(WORD_TO_TYPE.get(word));
      typeWords.push(word);
      if (PLURAL_WORDS.has(word)) group = true;
      if (MASS_WORDS.has(word)) mass = true;
      continue;
    }
    const suffix = SUFFIX_WORDS.find((w) => word.endsWith(w) && word.length - w.length >= 3);
    if (suffix) {
      terms.push({ text: word, prefix: word.slice(0, -suffix.length) });
      types.add(WORD_TO_TYPE.get(suffix));
      typeWords.push(suffix);
      if (PLURAL_WORDS.has(suffix)) group = true;
      if (MASS_WORDS.has(suffix)) mass = true;
      continue;
    }
    terms.push({ text: word, prefix: null });
  }
  return { terms, types, typeWords, group, mass, compact: words.join('') };
}

function prepared(device) {
  if (device._match) return device._match;
  const name = normalize(device.name);
  const room = normalize(device.room);
  device._match = {
    name,
    room,
    nameCompact: name.replace(/ /g, ''),
    roomCompact: room.replace(/ /g, ''),
    words: `${name} ${room}`.split(' ').filter((w) => w.length >= 3),
  };
  Object.defineProperty(device, '_match', { enumerable: false });
  return device._match;
}

function textMatches(token, haystack, words) {
  for (const stem of stems(token)) {
    if (haystack.includes(stem)) return true;
  }
  // "badezimmer" passt zum Raum "Bad", "kuechenregal" zu "Küche".
  return words.some((word) => token.startsWith(word) || stems(word).some((s) => s.length >= 4 && token.startsWith(s)));
}

/** Wo passt ein Suchwort: im Namen, im Raum oder gar nicht. */
function termPlace(term, m) {
  const candidates = term.prefix ? [term.text, term.prefix] : [term.text];
  for (const token of candidates) {
    if (textMatches(token, m.nameCompact, m.name.split(' ').filter((w) => w.length >= 3))) return 'name';
  }
  for (const token of candidates) {
    if (m.roomCompact && textMatches(token, m.roomCompact, m.room.split(' ').filter((w) => w.length >= 3))) return 'room';
  }
  return null;
}

function typeMatches(device, parsed) {
  if (!parsed.types.size) return true;
  if (parsed.types.has(device.type)) return true;
  // Eine Stehlampe an einer Zwischensteckdose ist für den Nutzer trotzdem eine Lampe.
  const m = prepared(device);
  for (const type of parsed.types) {
    for (const word of TYPE_WORDS[type] || []) {
      if (word.length >= 4 && stems(word).some((s) => s.length >= 4 && m.nameCompact.includes(s))) return true;
    }
  }
  return false;
}

/**
 * Sucht die Geräte zu einer Anfrage.
 * Ergebnis: { devices: [...] } bei eindeutigem Treffer oder gewollter Gruppe,
 * { ambiguous: [...] } bei mehreren möglichen Geräten, { none: true, suggestions: [...] } sonst.
 */
function resolveTargets(devices, query, { defaultRoom } = {}) {
  const raw = String(query || '').trim();
  if (!raw) return { none: true, suggestions: [] };

  const byId = devices.filter((d) => d.id === raw || d.nativeId === raw);
  if (byId.length) return { devices: byId };

  const parsed = parseQuery(raw);
  const exact = devices.filter((d) => {
    const m = prepared(d);
    return parsed.compact && (parsed.compact === m.nameCompact || parsed.compact === m.roomCompact + m.nameCompact || parsed.compact === m.nameCompact + m.roomCompact);
  });
  if (exact.length === 1 || (exact.length > 1 && parsed.group)) return { devices: exact };
  if (exact.length > 1) return { ambiguous: exact };

  let candidates = [];
  for (const device of devices) {
    if (!typeMatches(device, parsed)) continue;
    const m = prepared(device);
    const places = parsed.terms.map((term) => termPlace(term, m));
    if (places.some((p) => p === null)) continue;
    const inName = places.filter((p) => p === 'name').length;
    candidates.push({ device, inName, onlyRoom: places.length > 0 && inName === 0 });
  }

  if (!candidates.length) {
    const suggestions = suggest(devices, parsed);
    return { none: true, suggestions };
  }

  // Ohne Suchwort ("das Licht") zählt der Raum, in dem der Echo steht.
  let inDefaultRoom = false;
  if (!parsed.terms.length && !parsed.group && defaultRoom && candidates.length > 1) {
    const room = compact(defaultRoom);
    const inRoom = candidates.filter((c) => prepared(c.device).roomCompact === room);
    if (inRoom.length) {
      candidates = inRoom;
      inDefaultRoom = true;
    }
  }

  if (candidates.length === 1) return { devices: [candidates[0].device] };

  const best = Math.max(...candidates.map((c) => c.inName));
  const top = candidates.filter((c) => c.inName === best);
  if (top.length === 1 && best > 0) return { devices: [top[0].device] };

  const roomGroup = parsed.types.size > 0 && parsed.terms.length > 0 && top.every((c) => c.onlyRoom);
  if (parsed.group || (parsed.mass && (roomGroup || inDefaultRoom))) return { devices: top.map((c) => c.device) };
  return { ambiguous: top.map((c) => c.device) };
}

/** Editierdistanz für Tippfehler und Verhörer ("Waschmaschiene"). */
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

function suggest(devices, parsed) {
  const scored = devices
    .map((device) => {
      const m = prepared(device);
      let hits = parsed.terms.filter((term) => termPlace(term, m)).length + (typeMatches(device, parsed) && parsed.types.size ? 1 : 0);
      if (parsed.compact.length >= 5 && distance(parsed.compact, m.nameCompact) <= Math.max(2, Math.floor(m.nameCompact.length / 5))) hits += 2;
      return { device, hits };
    })
    .filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  return scored.slice(0, 6).map((entry) => entry.device);
}

/** Filtert eine Geräteliste locker nach Name, Raum oder Art (für geraete_abrufen). */
function filterDevices(devices, query) {
  if (!String(query || '').trim()) return devices;
  const resolved = resolveTargets(devices, query);
  if (resolved.devices) return resolved.devices;
  if (resolved.ambiguous) return resolved.ambiguous;
  return [];
}

module.exports = { compact, filterDevices, normalize, parseQuery, resolveTargets, TYPE_WORDS };
