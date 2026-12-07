'use strict';

// Wetter über Open-Meteo (kostenlos für private Nutzung, kein API-Schlüssel nötig).

const WMO = {
  0: 'klar',
  1: 'überwiegend klar',
  2: 'teilweise bewölkt',
  3: 'bedeckt',
  45: 'Nebel',
  48: 'Nebel mit Reif',
  51: 'leichter Nieselregen',
  53: 'Nieselregen',
  55: 'starker Nieselregen',
  56: 'gefrierender Nieselregen',
  57: 'starker gefrierender Nieselregen',
  61: 'leichter Regen',
  63: 'Regen',
  65: 'starker Regen',
  66: 'gefrierender Regen',
  67: 'starker gefrierender Regen',
  71: 'leichter Schneefall',
  73: 'Schneefall',
  75: 'starker Schneefall',
  77: 'Schneegriesel',
  80: 'leichte Regenschauer',
  81: 'Regenschauer',
  82: 'heftige Regenschauer',
  85: 'leichte Schneeschauer',
  86: 'starke Schneeschauer',
  95: 'Gewitter',
  96: 'Gewitter mit leichtem Hagel',
  99: 'Gewitter mit starkem Hagel',
};

function describeCode(code) {
  return WMO[code] || 'unbekannt';
}

class WeatherApi {
  constructor({ http }) {
    this.http = http;
  }

  /** Ort oder Postleitzahl -> Koordinaten. */
  async geocode(name, { countryCode } = {}) {
    const params = new URLSearchParams({ name, count: '1', language: 'de', format: 'json' });
    if (countryCode) params.set('countryCode', countryCode);
    const data = await this.http.request(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`, { timeoutMs: 2500 });
    const hit = data && data.results && data.results[0];
    if (!hit) return null;
    return {
      name: hit.name,
      region: hit.admin1 || '',
      country: hit.country_code || hit.country || '',
      lat: hit.latitude,
      lon: hit.longitude,
      timeZone: hit.timezone || null,
    };
  }

  async forecast({ lat, lon, timeZone, days = 3 }) {
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      timezone: timeZone || 'auto',
      forecast_days: String(Math.min(Math.max(days, 1), 7)),
      current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation,relative_humidity_2m',
      hourly: 'temperature_2m,precipitation_probability,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,wind_speed_10m_max',
      wind_speed_unit: 'kmh',
    });
    return this.http.request(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, { timeoutMs: 3000 });
  }
}

module.exports = { WeatherApi, describeCode };
