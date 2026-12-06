'use strict';

// Angaben über den Nutzer, die der Skill selbst herausfindet und im Profil zwischenspeichert:
// Zeitzone des Echo-Geräts, Vorname aus dem Amazon-Konto und Wohnort für das Wetter.

const { ToolInputError } = require('./errors');
const { isValidTimeZone } = require('./time');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const userCaches = new Map();

/** Kurzlebiger Zwischenspeicher pro Nutzer im warmen Lambda-Container (z. B. Kalenderliste). */
function getUserCache(userId, now = Date.now()) {
  const key = userId || 'anonym';
  let entry = userCaches.get(key);
  if (!entry || now - entry.createdAt > 10 * 60 * 1000) {
    entry = { createdAt: now, data: {} };
    userCaches.delete(key);
    userCaches.set(key, entry);
    if (userCaches.size > 50) userCaches.delete(userCaches.keys().next().value);
  }
  return entry.data;
}

/** Zeitzone des Echo-Geräts (höchstens einmal am Tag abgefragt), sonst TIMEZONE aus der Konfiguration. */
async function resolveTimeZone({ config, profile, alexa, now, log }) {
  const cached = isValidTimeZone(profile.timeZone) ? profile.timeZone : null;
  const checkedAt = profile.timeZoneCheckedAt || 0;
  const maxAge = cached ? DAY : HOUR;
  if (now - checkedAt < maxAge || !alexa || !alexa.token || !alexa.deviceId) return cached || config.timeZone;
  profile.timeZoneCheckedAt = now;
  try {
    const timeZone = await alexa.getTimeZone();
    if (isValidTimeZone(timeZone)) {
      profile.timeZone = timeZone;
      return timeZone;
    }
  } catch (err) {
    log.debug(`Zeitzone des Geräts nicht abrufbar: ${err.message}`);
  }
  return cached || config.timeZone;
}

/** Vorname: USER_NAME aus der Konfiguration oder (mit Freigabe) aus dem Amazon-Konto. */
async function resolveName({ config, profile, alexa, now, log }) {
  if (config.userName) return config.userName;
  const checkedAt = profile.nameCheckedAt || 0;
  if (now - checkedAt < DAY || !alexa || !alexa.token) return profile.givenName || '';
  profile.nameCheckedAt = now;
  try {
    const name = await alexa.getGivenName();
    if (typeof name === 'string' && name.trim()) profile.givenName = name.trim();
  } catch (err) {
    // Ohne Freigabe geht es auch; dann spricht Claude den Nutzer ohne Namen an.
    log.debug(`Vorname nicht abrufbar: ${err.message}`);
  }
  return profile.givenName || '';
}

/** Name des Wohnorts für den Systemprompt und die Websuche, ohne Netzabfrage. */
function knownLocationName(config, profile) {
  if (config.homeCity) return config.homeCity;
  return (profile.location && profile.location.name) || '';
}

/**
 * Koordinaten des Wohnorts für das Wetter: HOME_LAT/HOME_LON, sonst HOME_CITY, sonst die
 * Adresse des Echo-Geräts aus der Alexa-App (Freigabe nötig). Das Ergebnis wird 30 Tage gemerkt.
 */
async function resolveHomeLocation({ config, profile, alexa, weather, now }) {
  if (config.homeLat !== null && config.homeLon !== null) {
    return { name: config.homeCity || 'Zuhause', lat: config.homeLat, lon: config.homeLon, timeZone: null };
  }
  const source = config.homeCity ? `config:${config.homeCity}` : 'alexa';
  const cached = profile.location;
  if (cached && cached.source === source && now - (cached.at || 0) < 30 * DAY) return cached;

  let hit = null;
  if (config.homeCity) {
    hit = await weather.geocode(config.homeCity);
    if (!hit) throw new ToolInputError(`Der Wohnort "${config.homeCity}" aus der Konfiguration wurde nicht gefunden. Frag den Nutzer nach dem Ort.`);
  } else {
    if (!alexa || !alexa.token) throw new ToolInputError('Wohnort unbekannt. Frag den Nutzer nach dem Ort.');
    // Wirft PermissionRequiredError, wenn die Adressfreigabe fehlt; dann gibt es eine Karte in der App.
    const address = await alexa.getAddress();
    if (!address || !(address.city || address.postalCode)) {
      throw new ToolInputError('Für dieses Echo-Gerät ist in der Alexa-App keine Adresse hinterlegt. Frag den Nutzer nach dem Ort.');
    }
    const countryCode = address.countryCode || 'DE';
    if (address.city) hit = await weather.geocode(address.city, { countryCode });
    if (!hit && address.postalCode) hit = await weather.geocode(address.postalCode, { countryCode });
    if (!hit) throw new ToolInputError('Der Ort aus der Geräteadresse wurde nicht gefunden. Frag den Nutzer nach dem Ort.');
  }
  profile.location = { name: hit.name, lat: hit.lat, lon: hit.lon, timeZone: hit.timeZone || null, source, at: now };
  return profile.location;
}

module.exports = { getUserCache, knownLocationName, resolveHomeLocation, resolveName, resolveTimeZone };
