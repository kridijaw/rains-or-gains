import { cached, webStorage } from "./cache";
import { addDays, berlin, startOfDay, utcDate } from "./time";

// Bright Sky serves the last few days as preliminary observations that DWD still corrects.
const RECENT_DAYS = 3;
const RECENT_MAX_AGE_MS = 3600_000;
const OLD_MAX_AGE_MS = 7 * 86400_000;

export interface WeatherHour {
  ts: number;
  temperature: number | null;
  /** mm in the preceding hour */
  precipitation: number | null;
  /** seconds of sunshine in the preceding hour */
  sunshine: number | null;
  cloudCover: number | null;
}

/** Every hour from `start` 00:00 UTC to the midnight after `end`, both UTC dates. */
export function weatherUrl(lat: number, lon: number, start: string, end: string): string {
  return `https://api.brightsky.dev/weather?lat=${lat}&lon=${lon}&date=${start}&last_date=${addDays(end, 1)}&tz=UTC`;
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseBrightSky(body: unknown): WeatherHour[] {
  const weather = (body as { weather?: unknown } | null)?.weather;
  if (!Array.isArray(weather)) throw new Error("Bright Sky response has no weather");
  return weather.flatMap((w: Record<string, unknown> | null) => {
    const ts = typeof w?.timestamp === "string" ? Date.parse(w.timestamp) / 1000 : NaN;
    if (!Number.isFinite(ts)) return [];
    const sunshine = numOrNull(w?.sunshine);
    return [
      {
        ts,
        temperature: numOrNull(w?.temperature),
        precipitation: numOrNull(w?.precipitation),
        sunshine: sunshine === null ? null : sunshine * 60,
        cloudCover: numOrNull(w?.cloud_cover),
      },
    ];
  });
}

async function fetchWeather(url: string): Promise<WeatherHour[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Bright Sky HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return parseBrightSky(await res.json());
}

export async function getWeather(
  coords: { lat: number | null; lon: number | null },
  from: number,
  to: number,
  now = Date.now() / 1000,
): Promise<WeatherHour[]> {
  const { lat, lon } = coords;
  if (lat === null || lon === null) throw new Error("studio has no coordinates");
  const start = utcDate(from);
  const end = utcDate(to - 1);
  const maxAge = end >= addDays(utcDate(now), -RECENT_DAYS) ? RECENT_MAX_AGE_MS : OLD_MAX_AGE_MS;
  const key = `weather:v2:${lat.toFixed(3)},${lon.toFixed(3)}:${start}:${end}`;
  const hours = await cached(webStorage("sessionStorage"), key, maxAge, () => fetchWeather(weatherUrl(lat, lon, start, end)));
  return hours.filter((h) => h.ts >= from && h.ts < to);
}

/** Today's hours in Berlin, from midnight to midnight inclusive, with the forecast for the hours still ahead. */
export async function getWeatherToday(
  coords: { lat: number | null; lon: number | null },
  now = Date.now() / 1000,
): Promise<WeatherHour[]> {
  const { lat, lon } = coords;
  if (lat === null || lon === null) throw new Error("studio has no coordinates");
  const date = berlin(now).date;
  const from = startOfDay(date);
  const to = startOfDay(addDays(date, 1));
  const key = `weather:today:v2:${lat.toFixed(3)},${lon.toFixed(3)}:${date}`;
  const hours = await cached(webStorage("sessionStorage"), key, RECENT_MAX_AGE_MS, () =>
    fetchWeather(weatherUrl(lat, lon, utcDate(from), utcDate(to))),
  );
  return hours.filter((h) => h.ts >= from && h.ts <= to);
}
