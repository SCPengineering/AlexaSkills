'use strict';

const { ToolInputError } = require('../errors');
const { describeCode } = require('../weather-api');
const { weekdayName } = require('../time');

function round(value) {
  return typeof value === 'number' ? Math.round(value) : undefined;
}

/** Fasst die Open-Meteo-Antwort für Claude kompakt zusammen. */
function summarizeForecast(data, locationName, now) {
  const result = { ort: locationName };
  if (data.current) {
    result.jetzt = {
      temperatur: round(data.current.temperature_2m),
      gefuehlt: round(data.current.apparent_temperature),
      wetter: describeCode(data.current.weather_code),
      wind_kmh: round(data.current.wind_speed_10m),
      niederschlag_mm: data.current.precipitation,
      luftfeuchte: round(data.current.relative_humidity_2m),
    };
  }
  if (data.hourly && data.hourly.time) {
    const nowLocal = data.current && data.current.time ? data.current.time : null;
    const hours = [];
    for (let i = 0; i < data.hourly.time.length && hours.length < 6; i += 1) {
      const time = data.hourly.time[i];
      if (nowLocal && time <= nowLocal) continue;
      const hour = Number(time.slice(11, 13));
      if (hour % 3 !== 0) continue;
      hours.push({
        zeit: time.slice(11, 16),
        temperatur: round(data.hourly.temperature_2m[i]),
        regen_wahrscheinlichkeit: data.hourly.precipitation_probability ? data.hourly.precipitation_probability[i] : undefined,
        wetter: describeCode(data.hourly.weather_code[i]),
      });
    }
    result.naechste_stunden = hours;
  }
  if (data.daily && data.daily.time) {
    result.tage = data.daily.time.map((day, i) => ({
      datum: day,
      wochentag: weekdayName(day),
      wetter: describeCode(data.daily.weather_code[i]),
      min: round(data.daily.temperature_2m_min[i]),
      max: round(data.daily.temperature_2m_max[i]),
      regen_wahrscheinlichkeit: data.daily.precipitation_probability_max ? data.daily.precipitation_probability_max[i] : undefined,
      regen_mm: data.daily.precipitation_sum ? data.daily.precipitation_sum[i] : undefined,
      wind_max_kmh: data.daily.wind_speed_10m_max ? round(data.daily.wind_speed_10m_max[i]) : undefined,
      sonnenaufgang: data.daily.sunrise ? String(data.daily.sunrise[i]).slice(11, 16) : undefined,
      sonnenuntergang: data.daily.sunset ? String(data.daily.sunset[i]).slice(11, 16) : undefined,
    }));
  }
  result.abgerufen = now ? now.toISOString() : undefined;
  return result;
}

const weather = {
  name: 'wetter',
  phrase: null,
  description:
    'Aktuelles Wetter und Vorhersage (bis 7 Tage) für den Wohnort des Nutzers oder einen genannten Ort. ' +
    'Beim Antworten nur das Wichtigste nennen: Temperatur, Regen, ggf. Wind.',
  input_schema: {
    type: 'object',
    properties: {
      ort: { type: 'string', description: 'Optional: Ort, z. B. "Köln" oder "Mallorca". Ohne Angabe: Wohnort.' },
      tage: { type: 'integer', description: 'Tage Vorhersage inklusive heute, Standard 2, höchstens 7.' },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input, ctx) {
    let location;
    if (input.ort) {
      location = await ctx.weather.geocode(input.ort);
      if (!location) throw new ToolInputError(`Ort "${input.ort}" nicht gefunden`);
    } else {
      location = await ctx.resolveHomeLocation();
    }
    const days = Math.min(Math.max(input.tage || 2, 1), 7);
    const data = await ctx.weather.forecast({ lat: location.lat, lon: location.lon, timeZone: location.timeZone || ctx.timeZone, days });
    return summarizeForecast(data, location.name, ctx.now);
  },
};

module.exports = [weather];
module.exports.summarizeForecast = summarizeForecast;
