/* Chart.js factories. Replaces, verbatim-duplicated across the old modules:
   6 bar-tip-label plugins, 4 draw() destroy-then-recreate wrappers, 7 nearly
   identical horizontal-bar configs, and 4 copies of the date-tick callback. */

import { tok, alpha, clearTokCache, fmtMonth, fmtDay, parseDate } from "./common.js";

const registry = new Map();

/* Canvas pixels don't follow CSS tokens, so a theme flip needs a redraw. This
   destroys and rebuilds rather than mutating — Chart.js bakes colours in. */
export function draw(id, cfg) {
  const canvas = document.getElementById(id);
  if (!canvas) return null;
  if (typeof Chart === "undefined") { noChart(canvas); return null; }
  registry.get(id)?.destroy();
  const c = new Chart(canvas.getContext("2d"), cfg);
  registry.set(id, c);
  autoDescribe(canvas, cfg);
  return c;
}

/* Chart.js comes from a CDN. When it does not load, the chart's place says so and the rest of the page still paints. */
function noChart(canvas) {
  if (canvas.hidden) return;                               // already said, on an earlier paint
  canvas.hidden = true;
  const box = canvas.parentElement;
  if (!box) return;
  box.style.height = "auto";
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = "Chart not shown: the chart library did not load. Reload the page to try again.";
  box.appendChild(p);
}

/* A text alternative for every chart, unless the page wrote its own with
   describeCanvas: what is plotted, over what span, and where each series
   ends. 31 of 34 canvases had none. */
function autoDescribe(canvas, cfg) {
  if (canvas.dataset.described === "page") return;
  const labels = cfg?.data?.labels || [];
  const sets = (cfg?.data?.datasets || []).filter((d) => d.label);
  if (!sets.length) return;
  const last = (d) => {
    for (let i = d.data.length - 1; i >= 0; i--) {
      const v = d.data[i], y = v && typeof v === "object" ? v.y : v;
      if (y != null && !Number.isNaN(y)) return Math.abs(y) >= 100 ? Math.round(y) : Math.round(y * 100) / 100;
    }
    return "no value";
  };
  const span = labels.length ? ` from ${labels[0]} to ${labels[labels.length - 1]}` : "";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${cfg.type || "line"} chart of ${sets.map((d) => d.label).join(", ")}${span}. ` +
    `Last values: ${sets.map((d) => `${d.label} ${last(d)}`).join("; ")}.`);
  canvas.dataset.described = "auto";
}

export function destroyChart(id) {
  const c = registry.get(id);
  if (c) { c.destroy(); registry.delete(id); }
}

export function destroyAll() {
  for (const c of registry.values()) c.destroy();
  registry.clear();
}

export function applyChartDefaults() {
  clearTokCache();
  if (typeof Chart === "undefined") return;
  Chart.defaults.font.family = getComputedStyle(document.body).getPropertyValue("--font-num")
    || "ui-monospace, monospace";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = tok("--muted");
  Chart.defaults.borderColor = tok("--grid");
  Chart.defaults.plugins.legend.display = false;   // legends are our own HTML
  Chart.defaults.plugins.tooltip.backgroundColor = tok("--raised");
  Chart.defaults.plugins.tooltip.titleColor = tok("--ink");
  Chart.defaults.plugins.tooltip.bodyColor = tok("--ink-2");
  Chart.defaults.plugins.tooltip.borderColor = tok("--border-2");
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 8;
  Chart.defaults.plugins.tooltip.cornerRadius = 4;
  Chart.defaults.plugins.tooltip.boxPadding = 4;
  Chart.defaults.animation = false;
}

/* ---------- plugins ---------- */

export const crosshair = {
  id: "crosshair",
  afterDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.();
    if (!active?.length) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = tok("--baseline");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(active[0].element.x, chartArea.top);
    ctx.lineTo(active[0].element.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

/* One parameterised label plugin replaces pflabels / seclab / tipLabels /
   mvolabels / seclabels / barLabels. */
export function barLabels(labels, { color = "--ink-2", pad = 8 } = {}) {
  return {
    id: "barlabels-" + Math.random().toString(36).slice(2),
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      const meta = chart.getDatasetMeta(0);
      ctx.save();
      ctx.fillStyle = tok(color);
      ctx.font = `11px ${tok("--font-num") || "monospace"}`;
      ctx.textBaseline = "middle";
      meta.data.forEach((bar, i) => {
        const t = labels[i];
        if (t != null) ctx.fillText(t, bar.x + pad, bar.y);
      });
      ctx.restore();
    },
  };
}

/* Shades the pre-live region and marks where the real track record starts.
   This is the site's most substantive data-integrity affordance — the stats
   before this line are hypothetical, weights fitted on the window they are
   measured over. Preserved deliberately. */
export function liveMarker(dates, liveStart) {
  return {
    id: "livemarker",
    beforeDatasetsDraw(chart) {
      if (!liveStart) return;
      const i = dates.indexOf(liveStart);
      if (i < 0) return;
      const { ctx, chartArea, scales } = chart;
      const x = scales.x.getPixelForValue(i);
      ctx.save();
      ctx.fillStyle = alpha("--grid", 0.55);
      ctx.fillRect(chartArea.left, chartArea.top, x - chartArea.left, chartArea.bottom - chartArea.top);
      ctx.strokeStyle = tok("--baseline");
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = tok("--muted");
      ctx.font = `10px ${tok("--font-num") || "monospace"}`;
      ctx.fillText("hypothetical", chartArea.left + 6, chartArea.top + 12);
      ctx.fillText("live", x + 6, chartArea.top + 12);
      ctx.restore();
    },
  };
}

/* ---------- config factories ---------- */

/* Tick granularity follows the window. A short series labelled by month
   repeats the same tick four times; a multi-year one labelled by day is
   unreadable. The switch is at roughly four months. */
const dateTicks = (labels) => {
  const span = labels.length;
  // Day labels only when the axis covers a few months; quarter-end points spanning years read as "Jun 30 Mar 31".
  const first = labels[0], last = labels[span - 1];
  const days = typeof first === "string" && typeof last === "string" && /^\d{4}-\d{2}-\d{2}/.test(first) && /^\d{4}-\d{2}-\d{2}/.test(last)
    ? (parseDate(last) - parseDate(first)) / 864e5 : null;
  // Judged on the calendar span when the labels are dates: a daily-padded 97-day series fell back to month labels and
  // printed "Jul 26" four times (2026-10-21).
  const byDay = span > 1 && (days != null ? days <= 150 : span <= 90);
  // Not every line chart has dates on its x-axis: the volatility signature
  // plot is labelled in minutes and the spike-decay chart in day counts.
  // Formatting those as dates printed "Invalid Date" across the axis.
  const isDate = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) && !isNaN(parseDate(d));
  return {
    callback(v) {
      const d = labels[v] ?? "";
      if (!isDate(d)) return String(d);
      return byDay ? fmtDay(d) : fmtMonth(d);
    },
    maxRotation: 0,
    autoSkip: true,
    autoSkipPadding: 14,
    maxTicksLimit: typeof window !== "undefined" && window.innerWidth < 760 ? 4 : 8,   // phone: fewer, so dates don't run together
  };
};

export function lineConfig({ labels, series, yFmt = (v) => v, plugins = [] }) {
  return {
    type: "line",
    data: {
      labels,
      datasets: series.map((s) => ({
        label: s.label,
        data: s.data,
        borderColor: s.color,
        backgroundColor: s.fill ? alpha(s.color, 0.16) : undefined,
        fill: !!s.fill,
        borderWidth: s.width ?? 2,
        borderDash: s.dash || undefined,
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: s.color,
        pointHoverBorderColor: tok("--surface"),
        pointHoverBorderWidth: 2,
        tension: 0,
        order: s.order ?? 1,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { grid: { display: false }, border: { color: tok("--baseline") }, ticks: dateTicks(labels) },
        y: { grid: { color: tok("--grid") }, border: { display: false },
             ticks: { callback: yFmt } },
      },
      plugins: {
        tooltip: {
          callbacks: {
            title: (it) => labels[it[0].dataIndex],
            label: (c) => ` ${c.dataset.label}: ${yFmt(c.parsed.y)}`,
          },
        },
      },
    },
    plugins: [crosshair, ...plugins],
  };
}

/* Replaces 7 near-identical horizontal-bar blocks whose barThickness (15/18/
   20/22) and right padding (42/44/46/48) had drifted apart accidentally. */
/* Category labels on a horizontal bar chart: the long sector names lose their first letters on a phone. */
const SHORT = { "Information Technology": "Info tech", "Communication Services": "Comm services", "Consumer Discretionary": "Cons. discretionary",
                "Consumer Staples": "Cons. staples", "Health Care": "Health care", "Real Estate": "Real estate", "Financial Services": "Financials",
                "Consumer Cyclical": "Cons. cyclical", "Consumer Defensive": "Cons. defensive", "Basic Materials": "Materials" };
function shortLabel(s) {
  const narrow = typeof window !== "undefined" && window.innerWidth < 760;
  if (!narrow || typeof s !== "string") return s;
  const t = SHORT[s] || s;
  return t.length > 18 ? t.slice(0, 17) + "…" : t;
}

export function hbarConfig({ labels, values, colors, valueLabels, fmt = (v) => v + "%",
                             thickness = 14, padRight = 52 }) {
  return {
    type: "bar",
    data: {
      labels,
      datasets: [{
        data: values,
        backgroundColor: colors,
        borderRadius: { topRight: 2, bottomRight: 2 },
        borderSkipped: "start",
        barThickness: thickness,
      }],
    },
    options: {
      indexAxis: "y",
      responsive: true, maintainAspectRatio: false,
      layout: { padding: { right: padRight } },
      scales: {
        x: { grid: { color: tok("--grid") }, border: { display: false },
             ticks: { callback: fmt } },
        y: { grid: { display: false }, border: { color: tok("--baseline") },
             ticks: { color: tok("--ink-2"), font: { size: 11 }, callback(v) { return shortLabel(this.getLabelForValue(v)); } } },
      },
      plugins: {
        tooltip: { callbacks: { label: (c) => ` ${fmt(c.parsed.x)}` } },
      },
    },
    plugins: valueLabels ? [barLabels(valueLabels)] : [],
  };
}

export function doughnutConfig({ labels, values, colors, fmt = (v) => v.toFixed(2) + "%" }) {
  return {
    type: "doughnut",
    data: {
      labels,
      datasets: [{
        data: values,
        backgroundColor: colors,
        borderColor: tok("--surface"),
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      cutout: "62%",
      plugins: { tooltip: { callbacks: { label: (c) => ` ${c.label}: ${fmt(c.parsed)}` } } },
    },
  };
}

/* Charts are invisible to screen readers without this — the old site had 17
   unnamed <canvas> elements. */
export function describeCanvas(id, label) {
  const c = document.getElementById(id);
  if (!c) return;
  c.setAttribute("role", "img");
  c.setAttribute("aria-label", label);
  c.dataset.described = "page";
}
