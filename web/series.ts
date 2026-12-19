import type { HourlyTuple, LatestSample } from "./api";
import { dayKind, type Holiday, holidayCalendar } from "./holidays";
import { addDays, berlin, daysBetween, hourFloor, startOfDay } from "./time";
import { MIN_WEEKS, openHours, type OpenHours, type TypicalModel, type TypicalSource } from "./typical";
import type { WeatherHour } from "./weather";

export const STALE_AFTER = 15 * 60;

/** Own means and the scaled profile share the percentage axis; the raw profile does not. */
export const isComparable = (source: TypicalSource): boolean => source === "own" || source === "profile-scaled";

export const usualValue =
  (model: Pick<TypicalModel, "typical">) =>
  (weekday: number, hour: number): number | null => {
    const t = model.typical(weekday, hour);
    return isComparable(t.source) ? t.value : null;
  };

export const hourOfDay = (ts: number): number => berlin(ts).hour + (ts - hourFloor(ts)) / 3600;

const TERMS: Record<string, string> = {
  low: "Not busy",
  medium: "Moderately busy",
  high: "Busy",
  vhigh: "Very busy",
  full: "Full",
};

export const termLabel = (term: string | null): string | null => (term === null ? null : (TERMS[term] ?? term));

export type Freshness =
  | { state: "none" }
  | { state: "ok" | "stale" | "error" | "hidden"; age: number };

export function freshness(latest: LatestSample | null, now: number): Freshness {
  if (!latest) return { state: "none" };
  const age = Math.max(0, now - latest.ts);
  if (latest.error) return { state: "error", age };
  if (age > STALE_AFTER) return { state: "stale", age };
  if (latest.hidden || latest.percentage === null) return { state: "hidden", age };
  return { state: "ok", age };
}

export function lastGood(samples: readonly [number, number | null][]): { ts: number; percentage: number } | null {
  for (let i = samples.length - 1; i >= 0; i--) {
    const [ts, percentage] = samples[i];
    if (percentage !== null) return { ts, percentage };
  }
  return null;
}

export function dayTicks(from: number, to: number, maxTicks: number): number[] {
  const first = berlin(from).date;
  const days = daysBetween(first, berlin(to).date) + 1;
  const step = [1, 2, 7, 14, 28].find((s) => Math.ceil(days / s) <= Math.max(1, maxTicks)) ?? 28;
  const ticks: number[] = [];
  for (let i = 0; i <= days; i += step) {
    const t = startOfDay(addDays(first, i));
    if (t >= from && t <= to) ticks.push(t);
  }
  return ticks;
}

export interface HourPoint {
  ts: number;
  avg: number | null;
  max: number | null;
  n: number;
  typical: number | null;
}

// Hours without a row get avg null so lines break there.
export function hourSeries(
  hourly: readonly HourlyTuple[],
  from: number,
  to: number,
  usual: (weekday: number, hour: number) => number | null,
): HourPoint[] {
  const byTs = new Map(hourly.map((row) => [row[0], row]));
  const points: HourPoint[] = [];
  for (let ts = hourFloor(from); ts < to; ts += 3600) {
    const row = byTs.get(ts);
    const { weekday, hour } = berlin(ts);
    points.push({
      ts,
      avg: row?.[1] ?? null,
      max: row?.[2] ?? null,
      n: row?.[3] ?? 0,
      typical: usual(weekday, hour),
    });
  }
  return points;
}

export function dataDays(hourly: readonly HourlyTuple[], now: number): number {
  const first = hourly.find((r) => r[1] !== null);
  return first ? daysBetween(berlin(first[0]).date, berlin(now).date) + 1 : 0;
}

export interface DayTotal {
  date: string;
  start: number;
  end: number;
  precipitation: number | null;
}

/** Precipitation summed per Berlin day; a weather hour `ts` covers [ts - 1h, ts). */
export function dailyPrecipitation(weather: readonly WeatherHour[]): DayTotal[] {
  const days = new Map<string, DayTotal>();
  for (const h of weather) {
    if (h.precipitation === null) continue;
    const date = berlin(h.ts - 3600).date;
    let day = days.get(date);
    if (!day) {
      day = { date, start: startOfDay(date), end: startOfDay(addDays(date, 1)), precipitation: 0 };
      days.set(date, day);
    }
    day.precipitation = (day.precipitation ?? 0) + h.precipitation;
  }
  return [...days.values()].sort((a, b) => a.start - b.start);
}

export const RAIN_MIN_MM = 0.5;
export const RAIN_BUCKETS = ["Dry", "0.5 to 2 mm", "2 mm or more"] as const;
export type RainBucket = (typeof RAIN_BUCKETS)[number];
export const rainBucket = (mm: number): RainBucket => (mm < RAIN_MIN_MM ? "Dry" : mm < 2 ? "0.5 to 2 mm" : "2 mm or more");

/** Berlin hours, end exclusive. */
export const DAY_PARTS = [
  { part: "Morning", start: 6, end: 12 },
  { part: "Afternoon", start: 12, end: 17 },
  { part: "Evening", start: 17, end: 23 },
] as const;
export type DayPart = (typeof DAY_PARTS)[number]["part"];

export const DAY_GROUPS = ["Normal day", "School holiday", "Public holiday"] as const;
export type DayGroup = (typeof DAY_GROUPS)[number];

export interface Residual {
  ts: number;
  avg: number;
  typical: number;
  /** Hourly mean relative to usual, in % of usual */
  residual: number;
  n: number;
  source: TypicalSource;
  temperature: number | null;
  precipitation: number | null;
  day: DayGroup;
}

/** Hours on days that are neither a public nor a school holiday. */
export function normalHours(hourly: readonly HourlyTuple[], holidays: readonly Holiday[]): HourlyTuple[] {
  const calendar = holidayCalendar(holidays);
  return hourly.filter(([ts]) => dayKind(calendar, berlin(ts).date) === null);
}

// Below this the relative residual is mostly rounding noise: 1 point on a usual 3% reads as 33%.
export const MIN_USUAL_PCT = 10;

// Weather joins on ts + 3600: a weather hour's precipitation at h covers the hour before h.
export function residuals(
  hourly: readonly HourlyTuple[],
  model: Pick<TypicalModel, "typical">,
  weather: readonly WeatherHour[],
  holidays: readonly Holiday[],
): Residual[] {
  const weatherAt = new Map(weather.map((w) => [w.ts, w]));
  const calendar = holidayCalendar(holidays);
  const rows: Residual[] = [];
  for (const [ts, avg, , n] of hourly) {
    if (avg === null || n <= 0) continue;
    const { date, weekday, hour } = berlin(ts);
    const t = model.typical(weekday, hour);
    if (t.value === null || !isComparable(t.source) || t.value < MIN_USUAL_PCT) continue;
    const w = weatherAt.get(ts + 3600);
    const kind = dayKind(calendar, date);
    rows.push({
      ts,
      avg,
      typical: t.value,
      residual: ((avg - t.value) / t.value) * 100,
      n,
      source: t.source,
      temperature: w?.temperature ?? null,
      precipitation: w?.precipitation ?? null,
      day: kind === "public" ? "Public holiday" : kind === "school" ? "School holiday" : "Normal day",
    });
  }
  return rows;
}

export const LOCAL_DAYS = 3;
export const MIN_LOCAL_DAYS = 3;
export const MIN_DAY_HOURS = 8;
export const MIN_PART_HOURS = 3;

export interface PartEffect {
  date: string;
  part: DayPart;
  ts: number;
  hours: number;
  deviation: number;
  level: number | null;
  effect: number | null;
  rain: number | null;
  temperature: number | null;
  day: DayGroup;
}

interface Pool {
  diff: number;
  typical: number;
  hours: number;
}

const addTo = (pool: Pool, r: Residual) => {
  pool.diff += r.avg - r.typical;
  pool.typical += r.typical;
  pool.hours++;
};

/** Each part of a day against the same studio's days within LOCAL_DAYS; `rows` must come from one studio. */
export function partEffects(rows: readonly Residual[], weather: readonly WeatherHour[]): PartEffect[] {
  const weatherAt = new Map(weather.map((w) => [w.ts, w]));
  const days = new Map<string, { day: DayGroup; all: Pool; parts: Map<DayPart, Pool> }>();
  for (const r of rows) {
    const { date, hour } = berlin(r.ts);
    let d = days.get(date);
    if (!d) {
      d = { day: r.day, all: { diff: 0, typical: 0, hours: 0 }, parts: new Map() };
      days.set(date, d);
    }
    addTo(d.all, r);
    const part = DAY_PARTS.find((p) => hour >= p.start && hour < p.end)?.part;
    if (!part) continue;
    let pool = d.parts.get(part);
    if (!pool) {
      pool = { diff: 0, typical: 0, hours: 0 };
      d.parts.set(part, pool);
    }
    addTo(pool, r);
  }

  const out: PartEffect[] = [];
  for (const date of [...days.keys()].sort()) {
    const d = days.get(date)!;
    const near = { diff: 0, typical: 0, hours: 0 };
    let nearDays = 0;
    for (let i = -LOCAL_DAYS; i <= LOCAL_DAYS; i++) {
      const other = i === 0 ? undefined : days.get(addDays(date, i));
      if (!other || other.day !== d.day || other.all.hours < MIN_DAY_HOURS) continue;
      near.diff += other.all.diff;
      near.typical += other.all.typical;
      nearDays++;
    }
    const level = nearDays >= MIN_LOCAL_DAYS && near.typical > 0 ? (near.diff / near.typical) * 100 : null;
    const clock: number[] = [];
    for (let ts = startOfDay(date); ts < startOfDay(addDays(date, 1)); ts += 3600) clock.push(ts);

    for (const { part, start, end } of DAY_PARTS) {
      const pool = d.parts.get(part);
      if (!pool || pool.hours < MIN_PART_HOURS) continue;
      const hours = clock.filter((ts) => {
        const h = berlin(ts).hour;
        return h >= start && h < end;
      });
      let rain: number | null = 0;
      let tempSum = 0;
      let tempN = 0;
      for (const ts of hours) {
        const w = weatherAt.get(ts + 3600);
        if (w?.precipitation == null) rain = null;
        else if (rain !== null) rain += w.precipitation;
        if (w?.temperature != null) {
          tempSum += w.temperature;
          tempN++;
        }
      }
      const deviation = (pool.diff / pool.typical) * 100;
      out.push({
        date,
        part,
        ts: hours[0],
        hours: pool.hours,
        deviation,
        level,
        effect: level === null ? null : deviation - level,
        // Float sums of 0.1 mm readings land just under bucket edges: 0.7 + 0.6 + 0.7 is 1.9999999999999998.
        rain: rain === null || hours.length === 0 ? null : Math.round(rain * 10) / 10,
        temperature: tempN ? tempSum / tempN : null,
        day: d.day,
      });
    }
  }
  return out;
}

export interface GroupStats<G extends string> {
  group: G;
  n: number;
  /** Distinct dates among the n rows; hours of one day are not independent. */
  days: number;
  mean: number | null;
  median: number | null;
  q1: number | null;
  q3: number | null;
  /** Tukey whisker ends: the furthest values within 1.5 IQR of the box. */
  lo: number | null;
  hi: number | null;
  outliers: number[];
}

/** Linear-interpolated quantile of an ascending array. */
const quantile = (sorted: number[], p: number): number | null => {
  if (sorted.length === 0) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo);
};

export function groupStats<T, G extends string>(
  rows: readonly T[],
  groups: readonly G[],
  groupOf: (row: T) => G | null,
  value: (row: T) => number,
  dateOf: (row: T) => string,
): GroupStats<G>[] {
  const buckets = new Map<G, { values: number[]; dates: Set<string> }>(groups.map((g) => [g, { values: [], dates: new Set() }]));
  for (const row of rows) {
    const g = groupOf(row);
    const b = g === null ? undefined : buckets.get(g);
    if (!b) continue;
    b.values.push(value(row));
    b.dates.add(dateOf(row));
  }
  return groups.map((group) => {
    const { values, dates } = buckets.get(group) ?? { values: [], dates: new Set() };
    const sorted = [...values].sort((a, b) => a - b);
    const q1 = quantile(sorted, 0.25);
    const q3 = quantile(sorted, 0.75);
    const fence = q1 === null || q3 === null ? null : 1.5 * (q3 - q1);
    const inside = fence === null ? [] : sorted.filter((v) => v >= (q1 as number) - fence && v <= (q3 as number) + fence);
    return {
      group,
      n: values.length,
      days: dates.size,
      mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      median: quantile(sorted, 0.5),
      q1,
      q3,
      lo: inside.length ? inside[0] : null,
      hi: inside.length ? inside[inside.length - 1] : null,
      outliers: fence === null ? [] : sorted.filter((v) => v < (q1 as number) - fence || v > (q3 as number) + fence),
    };
  });
}

export interface Slot {
  hour: number;
  v: number;
}

export interface Outlook {
  state: "before" | "open" | "after";
  hours: OpenHours;
  /** Rest of today, from now to the last open hour; x is the Berlin hour of day. */
  expected: { x: number; v: number }[];
  /** Quietest hour left, only if clearly quieter than now. */
  best: Slot | null;
  /** First hour clearly quieter than now. */
  quieterFrom: Slot | null;
  peak: Slot | null;
}

/** Hours over which today's difference from usual fades back to the usual curve. */
export const OUTLOOK_DECAY_H = 1.5;
const QUIETER_BY = 10;
const BEST_BY = 5;

export function outlook(
  usual: readonly (number | null)[],
  hours: OpenHours | null,
  nowX: number,
  current: number | null,
): Outlook | null {
  if (usual.every((v) => v === null)) return null;
  const h = hours ?? { open: 0, close: 24 };
  const state = nowX < h.open ? "before" : nowX >= h.close ? "after" : "open";
  const here = usual[Math.floor(nowX)] ?? null;
  const shift = state === "open" && current !== null && here !== null ? current - here : 0;
  const at = (x: number): number | null => {
    const u = usual[Math.floor(x)] ?? null;
    return u === null ? null : Math.max(0, u + shift * Math.exp(-(x - nowX) / OUTLOOK_DECAY_H));
  };

  const slots: Slot[] = [];
  if (state !== "after")
    for (let hour = Math.max(h.open, Math.floor(nowX) + 1); hour < h.close; hour++) {
      const v = at(hour + 0.5);
      if (v !== null) slots.push({ hour, v });
    }
  const expected: { x: number; v: number }[] = [];
  if (state === "open") {
    const start = current ?? at(nowX);
    if (start !== null) expected.push({ x: nowX, v: start });
    if (Math.floor(nowX) + 0.5 > nowX && here !== null) expected.push({ x: Math.floor(nowX) + 0.5, v: at(Math.floor(nowX) + 0.5)! });
    expected.push(...slots.map((s) => ({ x: s.hour + 0.5, v: s.v })));
  }

  const ref = state === "open" ? current : null;
  const min = slots.reduce<Slot | null>((a, s) => (a === null || s.v < a.v ? s : a), null);
  const peak = slots.reduce<Slot | null>((a, s) => (a === null || s.v > a.v ? s : a), null);
  return {
    state,
    hours: h,
    expected,
    best: min && (ref === null || min.v <= ref - BEST_BY) ? min : null,
    quieterFrom: ref === null ? null : (slots.find((s) => s.v <= ref - QUIETER_BY) ?? null),
    peak,
  };
}

/** Days of own data before the weather comparison is worth reading. */
export const EFFECT_DAYS = 56;

export interface DataProgress {
  /** Berlin date of the first own sample */
  since: string | null;
  days: number;
  profile: boolean;
  fitHours: number;
  /** The usual value is on the percentage scale somewhere (scaled profile or own means). */
  onScale: boolean;
  /** Share of open weekday x hour cells whose usual value comes from own data. */
  ownShare: number;
  ownCompleteFrom: string | null;
  comparableHours: number;
  effectFrom: string | null;
}

export function dataProgress(hourly: readonly HourlyTuple[], model: TypicalModel, now: number): DataProgress {
  const first = hourly.find((r) => r[1] !== null);
  const since = first ? berlin(first[0]).date : null;
  let open = 0;
  let own = 0;
  for (let d = 0; d < 7; d++) {
    const h = openHours(model, d) ?? { open: 0, close: 24 };
    for (let hour = h.open; hour < h.close; hour++) {
      open++;
      if (model.own[d][hour].weeks >= MIN_WEEKS) own++;
    }
  }
  const usual = usualValue(model);
  const comparableHours = hourly.filter(([ts, avg, , n]) => {
    if (avg === null || n <= 0) return false;
    const { weekday, hour } = berlin(ts);
    return usual(weekday, hour) !== null;
  }).length;
  return {
    since,
    days: dataDays(hourly, now),
    profile: model.profile !== null,
    fitHours: model.fitHours,
    onScale: model.scale !== null || own > 0,
    ownShare: open ? own / open : 0,
    // The first day is partial, so the last weekday sees its third full day 3 weeks later.
    ownCompleteFrom: since && addDays(since, 7 * MIN_WEEKS),
    comparableHours,
    effectFrom: since && addDays(since, EFFECT_DAYS),
  };
}
