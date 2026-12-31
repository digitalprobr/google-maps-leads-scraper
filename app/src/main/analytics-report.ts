/**
 * The Analytics screen's report as a standalone HTML page, ready to print to
 * PDF. Pure: same numbers in, same page out. No script, no network, everything
 * inline, so the hidden window can render it with JavaScript switched off.
 */
import { BrowserWindow } from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import type { CampaignCoverage, CampaignHealth, CampaignSummary } from "./campaign-service";

export interface ReportInput {
  summary: CampaignSummary;
  coverage: CampaignCoverage | null;
  health: CampaignHealth | null;
}

const esc = (v: unknown): string =>
  String(v ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c
  );

const num = (v: number): string => v.toLocaleString("en-US");
const pct = (part: number, whole: number): string =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;

const CSS = `*{box-sizing:border-box}
body{margin:0;font:12px/1.45 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#16181d}
h1{font-size:18px;margin:0}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6b7280;margin:20px 0 6px}
.head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #16181d;padding-bottom:8px}
.sub{color:#6b7280}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.kpi{border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px}
.kpi .k{font-size:10px;color:#6b7280}
.kpi .v{font-size:16px;font-weight:600}
.kpi .s{font-size:10px;color:#6b7280}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #e5e7eb}
th{font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:600}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.track{background:#eef0f4;border-radius:3px;height:8px;min-width:70px}
.fill{background:#2563eb;height:8px;border-radius:3px}
.note{margin-top:16px;font-size:10px;color:#6b7280}
.charts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.chartbox{border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;break-inside:avoid}
.chartbox .t{font-size:10px;color:#6b7280;margin-bottom:4px}
.donut{display:flex;align-items:center;gap:8px}
.legend{font-size:10px;line-height:1.6}
.sw{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px}
.plot{width:100%;height:auto;display:block}
.chart{border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;margin-top:8px;break-inside:avoid}
.chart .t{font-size:10px;color:#6b7280;margin-bottom:4px}
.lg{display:inline-block;margin-right:10px;font-size:10px}`;

const kpi = (label: string, value: string, sub = ""): string =>
  `<div class="kpi"><div class="k">${esc(label)}</div><div class="v">${esc(value)}</div>` +
  (sub ? `<div class="s">${esc(sub)}</div>` : "") +
  `</div>`;

const bar = (value: number, max: number): string =>
  `<div class="track"><div class="fill" style="width:${max === 0 ? 0 : Math.round((value / max) * 100)}%"></div></div>`;

// ─── Charts: plain inline SVG, no script and no library, so the hidden
// window prints them with JavaScript switched off. ──────────────────────────

type Slice = { name: string; value: number; color: string };

/** Donut chart: one arc per slice, plus a legend with value and share. */
function donutSvg(slices: Slice[]): string {
  const shown = slices.filter((x) => x.value > 0);
  const total = shown.reduce((sum, x) => sum + x.value, 0);
  if (total === 0) return `<p class="sub">No data.</p>`;
  const R = 42;
  const SW = 22;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = shown
    .map((x) => {
      const len = (x.value / total) * C;
      const el =
        `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${x.color}" stroke-width="${SW}"` +
        ` stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}"` +
        ` stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 60 60)"/>`;
      offset += len;
      return el;
    })
    .join("");
  const legend = shown
    .map(
      (x) =>
        `<div><span class="sw" style="background:${x.color}"></span>${esc(x.name)}` +
        ` <b>${num(x.value)}</b> <span class="sub">${pct(x.value, total)}</span></div>`
    )
    .join("");
  return (
    `<div class="donut"><svg viewBox="0 0 120 120" width="130" height="130">${arcs}</svg>` +
    `<div class="legend">${legend}</div></div>`
  );
}

/** Column chart. With `b` set, each column is stacked (a over b). */
function columnSvg(rows: Array<{ name: string; a: number; b?: number }>, colors: [string, string]): string {
  const W = 620;
  const H = 200;
  const padL = 34;
  const padR = 8;
  const padT = 10;
  const padB = 46;
  const max = rows.reduce((m, r) => Math.max(m, r.a + (r.b ?? 0)), 0);
  if (rows.length === 0 || max === 0) return `<p class="sub">No data.</p>`;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / rows.length;
  const bw = Math.max(4, Math.min(26, step - 3));
  const base = padT + plotH;

  const grid = [0, 0.5, 1]
    .map((t) => {
      const yy = base - t * plotH;
      return (
        `<line x1="${padL}" y1="${yy.toFixed(1)}" x2="${W - padR}" y2="${yy.toFixed(1)}" stroke="#e5e7eb"/>` +
        `<text x="${padL - 4}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="8" fill="#6b7280">${num(Math.round(max * t))}</text>`
      );
    })
    .join("");

  const bars = rows
    .map((r, i) => {
      const cx = padL + step * i + step / 2;
      const hA = (r.a / max) * plotH;
      let s =
        `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(base - hA).toFixed(1)}" width="${bw.toFixed(1)}"` +
        ` height="${hA.toFixed(1)}" fill="${colors[0]}"/>`;
      if (r.b && r.b > 0) {
        const hB = (r.b / max) * plotH;
        s +=
          `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(base - hA - hB).toFixed(1)}" width="${bw.toFixed(1)}"` +
          ` height="${hB.toFixed(1)}" fill="${colors[1]}"/>`;
      }
      const ly = (base + 10).toFixed(1);
      const label = r.name.length > 11 ? `${r.name.slice(0, 10)}…` : r.name;
      s +=
        `<text x="${cx.toFixed(1)}" y="${ly}" font-size="8" fill="#6b7280" text-anchor="end"` +
        ` transform="rotate(-35 ${cx.toFixed(1)} ${ly})">${esc(label)}</text>`;
      return s;
    })
    .join("");

  return `<svg class="plot" viewBox="0 0 ${W} ${H}">${grid}${bars}</svg>`;
}

/** Line chart of a running total, one point per chunk in run order. */
function lineSvg(names: string[], values: number[], color: string): string {
  const W = 620;
  const H = 180;
  const padL = 40;
  const padR = 10;
  const padT = 12;
  const padB = 46;
  const max = values.reduce((m, v) => Math.max(m, v), 0);
  if (values.length === 0 || max === 0) return `<p class="sub">No data.</p>`;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const base = padT + plotH;
  const x = (i: number) =>
    padL + (values.length === 1 ? plotW / 2 : (i * plotW) / (values.length - 1));
  const y = (v: number) => base - (v / max) * plotH;

  const grid = [0, 0.5, 1]
    .map((t) => {
      const yy = base - t * plotH;
      return (
        `<line x1="${padL}" y1="${yy.toFixed(1)}" x2="${W - padR}" y2="${yy.toFixed(1)}" stroke="#e5e7eb"/>` +
        `<text x="${padL - 4}" y="${(yy + 3).toFixed(1)}" text-anchor="end" font-size="8" fill="#6b7280">${num(Math.round(max * t))}</text>`
      );
    })
    .join("");

  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${padL},${base.toFixed(1)} ${pts} ${x(values.length - 1).toFixed(1)},${base.toFixed(1)}`;
  const dots =
    values.length <= 60
      ? values
          .map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2" fill="${color}"/>`)
          .join("")
      : "";

  // Label only the first and last chunk, so a long campaign stays readable.
  const labelAt = (i: number, anchor: string) => {
    const lx = x(i).toFixed(1);
    const ly = (base + 10).toFixed(1);
    const name = names[i] ?? "";
    const label = name.length > 11 ? `${name.slice(0, 10)}…` : name;
    return (
      `<text x="${lx}" y="${ly}" font-size="8" fill="#6b7280" text-anchor="${anchor}"` +
      ` transform="rotate(-35 ${lx} ${ly})">${esc(label)}</text>`
    );
  };
  const labels =
    names.length === 1
      ? labelAt(0, "end")
      : labelAt(0, "end") + labelAt(names.length - 1, "start");

  return `<svg class="plot" viewBox="0 0 ${W} ${H}">${grid}` +
    `<polygon points="${area}" fill="${color}" fill-opacity="0.10"/>` +
    `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/>` +
    `${dots}${labels}</svg>`;
}

/** The whole report as one HTML document. */
export function renderAnalyticsReport(input: ReportInput): string {
  const { summary: s, coverage, health: h } = input;
  const chunks = h?.chunks ?? [];
  const maxLeads = chunks.reduce((m, c) => Math.max(m, c.leads), 0);

  const states = Object.entries(s.jobs)
    .filter(([key, value]) => key !== "total" && value > 0)
    .map(([key, value]) => ({ name: key, value }));
  const maxState = states.reduce((m, x) => Math.max(m, x.value), 0);

  // Charts. Same series the screen draws, minus the parts that need a clock
  // or state the data does not store (see the note at the foot of the page).
  const STATE_COLORS: Record<string, string> = {
    completed: "#16a34a",
    running: "#2563eb",
    pending: "#2563eb",
    queued: "#2563eb",
    paused: "#f59e0b",
    interrupted: "#f59e0b",
    failed: "#dc2626",
    cancelled: "#9ca3af",
  };
  const stateSlices: Slice[] = states.map((x) => ({
    name: x.name,
    value: x.value,
    color: STATE_COLORS[x.name] ?? "#6b7280",
  }));
  const emailSlices: Slice[] = [
    { name: "Has email", value: s.withEmail, color: "#2563eb" },
    { name: "No email", value: Math.max(0, s.leads - s.withEmail), color: "#cbd5e1" },
  ];
  const phoneSlices: Slice[] = [
    { name: "Has phone", value: s.withPhone, color: "#16a34a" },
    { name: "No phone", value: Math.max(0, s.leads - s.withPhone), color: "#cbd5e1" },
  ];

  /** Busiest chunks first; everything past the cut becomes one "Others" column. */
  const byLeads = [...chunks].sort((a, b) => b.leads - a.leads);
  const leadsRows = [
    ...byLeads.slice(0, 20).map((c) => ({ name: c.label, a: c.leads })),
  ];
  const restLeads = byLeads.slice(20).reduce((sum, c) => sum + c.leads, 0);
  if (restLeads > 0) leadsRows.push({ name: "Others", a: restLeads });

  const tileRows = chunks.map((c) => ({
    name: c.label,
    a: c.tilesFinished,
    b: Math.max(0, c.tilesPlanned - c.tilesFinished),
  }));

  let running = 0;
  const cumValues = chunks.map((c) => (running += c.leads));
  const chunkNames = chunks.map((c) => c.label);

  const stateRows = states
    .map(
      (x) =>
        `<tr><td>${esc(x.name)}</td><td class="n">${num(x.value)}</td>` +
        `<td class="n">${pct(x.value, s.jobs.total)}</td><td>${bar(x.value, maxState)}</td></tr>`
    )
    .join("");

  const chunkRows = chunks
    .map(
      (c) =>
        `<tr><td>${esc(c.label)}</td><td>${esc(c.status)}</td>` +
        `<td class="n">${num(c.tilesFinished)}/${num(c.tilesPlanned)}</td>` +
        `<td class="n">${num(c.leads)}</td><td>${bar(c.leads, maxLeads)}</td>` +
        `<td class="n">${num(c.withEmail)}</td><td class="n">${num(c.withPhone)}</td>` +
        `<td class="n">${c.completenessScore}%</td><td class="n">${num(c.flaggedLeads)}</td></tr>`
    )
    .join("");

  const kpis =
    kpi("Leads", num(s.leads)) +
    kpi("With email", num(s.withEmail), `${pct(s.withEmail, s.leads)} of leads`) +
    kpi("With phone", num(s.withPhone), `${pct(s.withPhone, s.leads)} of leads`) +
    kpi("Coverage", pct(s.tilesDone, s.tilesTotal), `${num(s.tilesDone)} of ${num(s.tilesTotal)} tiles`) +
    kpi("Completeness", h ? `${h.completenessScore}%` : "—", "title, address, phone, website") +
    kpi("Missing phone", h ? `${h.missingPhonePct}%` : "—") +
    kpi("Missing website", h ? `${h.missingWebsitePct}%` : "—") +
    kpi("Yield per tile", h ? h.avgResultsPerTile.toFixed(1) : "—", "results per finished tile") +
    kpi("Flagged leads", h ? num(h.flaggedLeads) : "—", "website could not be read") +
    kpi("Duplicates skipped", h ? num(h.duplicatesSkipped) : "—") +
    kpi("Skipped leads", h ? num(h.skippedLeads) : "—", "not finished") +
    (coverage ? kpi("Tiles at cap", num(coverage.tilesAtCap), "may still hide businesses") : "");

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(s.name)} — Analytics</title>
<style>${CSS}</style></head><body>
<div class="head">
  <div><h1>${esc(s.name)}</h1><div class="sub">Analytics report · ${esc(s.status)} · created ${esc(s.created)}</div></div>
  <div class="sub">Generated ${esc(new Date().toLocaleString("en-US"))}</div>
</div>
<h2>Key numbers</h2>
<div class="kpis">${kpis}</div>
<h2>Charts</h2>
<div class="charts">
  <div class="chartbox"><div class="t">Chunk states</div>${donutSvg(stateSlices)}</div>
  <div class="chartbox"><div class="t">Email coverage</div>${donutSvg(emailSlices)}</div>
  <div class="chartbox"><div class="t">Phone coverage</div>${donutSvg(phoneSlices)}</div>
</div>
<div class="chart">
  <div class="t">Leads per chunk <span class="lg"><span class="sw" style="background:#2563eb"></span>leads</span></div>
  ${columnSvg(leadsRows, ["#2563eb", "#cbd5e1"])}
</div>
<div class="chart">
  <div class="t">Tiles per chunk <span class="lg"><span class="sw" style="background:#16a34a"></span>finished</span><span class="lg"><span class="sw" style="background:#cbd5e1"></span>unfinished</span></div>
  ${columnSvg(tileRows, ["#16a34a", "#cbd5e1"])}
</div>
<div class="chart">
  <div class="t">Cumulative leads, in run order <span class="lg"><span class="sw" style="background:#2563eb"></span>leads</span></div>
  ${lineSvg(chunkNames, cumValues, "#2563eb")}
</div>
<h2>Chunk states</h2>
${
  states.length === 0
    ? `<p class="sub">No chunks in this campaign.</p>`
    : `<table><thead><tr><th>State</th><th class="n">Chunks</th><th class="n">Share</th><th>Distribution</th></tr></thead><tbody>${stateRows}</tbody></table>`
}
<h2>Per chunk</h2>
${
  chunks.length === 0
    ? `<p class="sub">No chunk data stored for this campaign.</p>`
    : `<table><thead><tr><th>Chunk</th><th>Status</th><th class="n">Tiles</th><th class="n">Leads</th><th>Leads</th><th class="n">Email</th><th class="n">Phone</th><th class="n">Complete</th><th class="n">Flagged</th></tr></thead><tbody>${chunkRows}</tbody></table>`
}
<p class="note">Read from what the run already stored, at the moment this file was made. Duplicates skipped
counts only from the version that added the counter, so older jobs show 0. A job with no leads reports zeros,
not errors. Jobs store no finish time, so this report has no pace in places per minute. Completeness weights
title, address, phone and website equally and does not check that a phone or email is valid.</p>
</body></html>`;
}

/** Render an HTML string to PDF through a hidden window (no visible browser). */
export async function reportToPdf(html: string): Promise<Buffer> {
  const tmp = path.join(os.tmpdir(), `gmaps-analytics-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, "utf8");
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 1400,
    webPreferences: { javascript: false, contextIsolation: true, sandbox: true },
  });
  try {
    await win.loadFile(tmp);
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: "A4",
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
  } finally {
    win.destroy();
    fs.rmSync(tmp, { force: true });
  }
}
