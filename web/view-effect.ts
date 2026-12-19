import * as Plot from "@observablehq/plot";
import type { HourlyTuple } from "./api";
import { captionedBlock, chartBlock, dataTable, el, fmtDate, fmtSigned, legend, MARGIN, message, theme } from "./chart";
import type { Holiday } from "./holidays";
import {
  DAY_GROUPS,
  groupStats,
  partEffects,
  RAIN_BUCKETS,
  RAIN_MIN_MM,
  rainBucket,
  residuals,
  type GroupStats,
  type PartEffect,
} from "./series";
import { MIN_FIT_HOURS, MIN_WEEKS, type TypicalModel } from "./typical";
import type { WeatherHour } from "./weather";

export interface EffectInput {
  hourly: HourlyTuple[];
  model: TypicalModel;
  weather: WeatherHour[] | string | null;
  holidays: Holiday[] | string | null;
  width: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const countLabel = (s: GroupStats<string> | undefined) => (s ? `${plural(s.n, "part")} over ${plural(s.days, "day")}` : "0 parts");

export const EFFECT_INFO =
  "Effect: a part of the day's occupancy against the usual value for its weekday and hours, " +
  "minus the same figure for this studio's days within 3 days, so slow shifts do not count as weather.\n\n" +
  "In the box plots, thin ticks are single day parts, the shaded box holds the middle half, and the bold tick is the median. " +
  "Parts of one day move together, so the day count is the real sample size.\n\n" +
  "Temperature chart: compared with nearby days, % of usual.";

const NEARBY_INFO = "Compared with nearby days, % of usual";
const USUAL_INFO = "Compared with usual, %";
const axis = { grid: true, nice: true, label: "%" } as const;

function strip<G extends string>(
  parts: PartEffect[],
  stats: GroupStats<G>[],
  groupOf: (p: PartEffect) => G | null,
  value: (p: PartEffect) => number,
  width: number,
) {
  const c = theme();
  const byGroup = new Map(stats.map((s) => [s.group, s]));
  const data = parts.flatMap((p) => {
    const group = groupOf(p);
    return group === null ? [] : [{ group, v: value(p) }];
  });
  const medians = stats.filter((s) => s.median !== null);
  // Hundreds of ticks at a fixed opacity merge into a solid block; thin them out as the group grows.
  const tickOpacity = (g: G) => Math.min(0.5, Math.max(0.05, 2 / Math.sqrt(byGroup.get(g)?.n || 1)));
  const narrow = width / stats.length < 150;
  const count = (s: GroupStats<string> | undefined) => (s && narrow ? `${plural(s.n, "part")}, ${s.days} d` : countLabel(s));
  return Plot.plot({
    width,
    height: 220,
    ...MARGIN,
    marginBottom: 36,
    x: { domain: stats.map((s) => s.group), tickFormat: (g: G) => `${g}\n${count(byGroup.get(g))}`, tickSize: 0, label: null, padding: 0.3 },
    y: axis,
    marks: [
      Plot.ruleY([0], { stroke: c.baseline }),
      Plot.tickY(data, { x: "group", y: "v", stroke: c.neutral, strokeOpacity: (d) => tickOpacity(d.group), strokeWidth: 1, className: "fade" }),
      Plot.barY(medians, { x: "group", y1: "q1", y2: "q3", fill: c.neutral, fillOpacity: 0.12, stroke: c.muted, strokeWidth: 1.5, rx: 4, insetLeft: -6, insetRight: -6, className: "fade" }),
      Plot.tickY(medians, {
        x: "group",
        y: "median",
        stroke: c.text,
        strokeWidth: 3,
        strokeLinecap: "round",
        className: "pop pop-late",
        title: (s: GroupStats<G>) =>
          `${s.group}\nmedian ${fmtSigned(s.median, "%")}\nmiddle half ${fmtSigned(s.q1, "%")} to ${fmtSigned(s.q3, "%")}\nmean ${fmtSigned(s.mean, "%")}\n${countLabel(s)}`,
        tip: true,
      }),
    ],
  });
}

/** Returns false while there is nothing to compare yet. */
export function renderEffect(root: HTMLElement, input: EffectInput): boolean {
  const { hourly, model, weather, holidays, width } = input;
  const c = theme();
  const weatherRows = Array.isArray(weather) ? weather : [];
  const parts = partEffects(residuals(hourly, model, weatherRows, Array.isArray(holidays) ? holidays : []), weatherRows);
  if (parts.length === 0) {
    root.replaceChildren(
      message(
        model.scale === null && !model.own.some((r) => r.some((s) => s.weeks >= MIN_WEEKS))
          ? `Appears once the usual value is on the % scale (${MIN_FIT_HOURS} hours of own data overlapping the FitX profile).`
          : "Nothing to compare yet.",
      ),
    );
    return false;
  }
  const blocks: (HTMLElement | false)[] = [];

  const twoUp = width >= 760;
  const half = twoUp ? Math.floor((width - 24) / 2) : width;
  const dateOf = (p: PartEffect) => p.date;
  const rainOf = (p: PartEffect) => (p.effect === null || p.rain === null ? null : rainBucket(p.rain));
  const effectOf = (p: PartEffect) => p.effect as number;
  const deviationOf = (p: PartEffect) => p.deviation;
  const rainStats = groupStats(parts, RAIN_BUCKETS, rainOf, effectOf, dateOf);
  const dayStats = groupStats(parts, DAY_GROUPS, (p) => p.day, deviationOf, dateOf);

  if (weather === null) blocks.push(message("Loading weather…"));
  else if (typeof weather === "string") blocks.push(message(`Weather unavailable: ${weather}`, "error"));
  else {
    const scatter = parts
      .filter((p) => p.effect !== null && p.rain !== null && p.temperature !== null)
      .map((p) => ({ ...p, wet: (p.rain as number) >= RAIN_MIN_MM ? "Rain" : "Dry" }));
    blocks.push(
      chartBlock(
        null,
        Plot.plot({
          width,
          height: 260,
          ...MARGIN,
          x: { label: "Temperature, °C", nice: true },
          y: axis,
          color: { domain: ["Dry", "Rain"], range: [c.neutral, c.rain] },
          symbol: { domain: ["Dry", "Rain"], range: ["circle", "triangle"] },
          marks: [
            Plot.ruleY([0], { stroke: c.baseline }),
            Plot.dot(scatter, {
              x: "temperature",
              y: "effect",
              fill: "wet",
              symbol: "wet",
              r: 4,
              fillOpacity: (d: { wet: string }) => (d.wet === "Rain" ? 0.9 : 0.4),
              stroke: c.surface,
              strokeWidth: 1,
              className: "reveal",
            }),
            Plot.tip(
              scatter,
              Plot.pointer({
                x: "temperature",
                y: "effect",
                title: (p) =>
                  `${fmtDate(p.ts)}, ${p.part.toLowerCase()}\n${fmtSigned(p.effect, "%")} vs nearby days\n` +
                  `${p.temperature?.toFixed(1)} °C, ${p.rain?.toFixed(1)} mm`,
              }),
            ),
          ],
        }),
        legend([
          { label: `Dry (n = ${scatter.filter((r) => r.wet === "Dry").length})`, key: "dot", color: c.neutral },
          { label: `Rain (n = ${scatter.filter((r) => r.wet === "Rain").length})`, key: "triangle-up", color: c.rain },
        ]),
      ),
    );
  }

  const pair = el("div", { className: twoUp ? "pair" : "stack" });
  if (Array.isArray(weather))
    pair.append(
      captionedBlock("By rain in that part of the day", NEARBY_INFO, strip(parts, rainStats, rainOf, effectOf, half)),
    );
  pair.append(
    captionedBlock(
      "Holiday vs normal day",
      USUAL_INFO,
      strip(parts, dayStats, (p) => p.day, deviationOf, half),
      typeof holidays === "string" && message(`Holidays unavailable: ${holidays}`, "error small"),
    ),
  );
  blocks.push(pair);

  const fmtRow = (s: GroupStats<string>) => [s.group, s.n, s.days, fmtSigned(s.mean, "%"), fmtSigned(s.median, "%")];
  blocks.push(
    dataTable(
      "Groups as a table",
      ["Group", "Day parts", "Days", "Mean, %", "Median, %"],
      [...(Array.isArray(weather) ? rainStats.map(fmtRow) : []), ...dayStats.map(fmtRow)],
    ),
  );
  root.replaceChildren(...blocks.filter((b): b is HTMLElement => b !== false));
  return true;
}
