/**
 * Analytics: how a campaign went, from data the app already stored.
 *
 * Pick a campaign; the cards, charts and table read that campaign's own
 * summary, coverage and Run Health Summary. Nothing new is written: every
 * number is computed when asked (see main/campaign-service.ts health()).
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMapPalette, type MapPalette } from "@/lib/map-palette";
import { api, type CampaignHealth, type CampaignSummary } from "@/lib/wails";
import { StatusBadge } from "@/views/jobs-view";

/** Radix Select needs a non-empty value for "nothing selected". */
const NONE_SELECTED = "__none__";

const num = (v: number): string => v.toLocaleString();

/** Share of a whole, as the screen shows it. */
const share = (part: number, whole: number): string =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;

/** Chunk-state colours: the same meanings the campaign map paints. */
function statePaint(status: string, p: MapPalette): { fill: string; opacity: number } {
  switch (status) {
    case "completed":
      return { fill: p.accent, opacity: 0.9 };
    case "running":
    case "pending":
      return { fill: p.accent, opacity: 0.45 };
    case "paused":
    case "interrupted":
      return { fill: p.warn, opacity: 0.8 };
    case "failed":
      return { fill: p.error, opacity: 0.85 };
    default:
      return { fill: p.muted, opacity: 0.35 };
  }
}

function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-(--radius-card) bg-(--color-fill-1) p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-medium">{title}</h2>
        {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-(--radius-card) bg-(--color-fill-1) p-3">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground tabular-nums">{sub}</div>}
    </div>
  );
}

/** Chart tooltip, in the app's own palette. */
function chartTooltip(p: MapPalette) {
  return {
    contentStyle: {
      background: p.paper,
      border: `1px solid ${p.rule}`,
      borderRadius: 8,
      fontSize: 12,
    },
    labelStyle: { color: p.muted },
    itemStyle: { color: p.ink },
  };
}

/** A share of a whole (has / has not), as a donut. */
function Donut({
  data,
  colors,
  p,
}: {
  data: Array<{ name: string; value: number }>;
  colors: Array<{ fill: string; opacity: number }>;
  p: MapPalette;
}) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <PieChart>
        <Pie
          data={data}
          dataKey="value"
          nameKey="name"
          innerRadius={44}
          outerRadius={70}
          paddingAngle={1}
          stroke="none"
        >
          {data.map((d, i) => (
            <Cell
              key={d.name}
              fill={colors[i]?.fill ?? p.muted}
              fillOpacity={colors[i]?.opacity ?? 0.4}
            />
          ))}
        </Pie>
        <Tooltip {...chartTooltip(p)} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function AnalyticsView() {
  const p = useMapPalette();
  const [selected, setSelected] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const campaigns = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => api.listCampaigns(),
    refetchInterval: 5000,
  });
  const health = useQuery<CampaignHealth | null>({
    queryKey: ["campaign-health", selected],
    queryFn: () => api.getCampaignHealth(selected!),
    enabled: !!selected,
    refetchInterval: 5000,
  });

  const summary = useMemo<CampaignSummary | null>(
    () => campaigns.data?.find((c) => c.id === selected) ?? null,
    [campaigns.data, selected]
  );
  const h = health.data ?? null;
  const chunks = h?.chunks ?? [];

  /** Chunk states, out of the campaign's own job counters. */
  const states = useMemo(() => {
    const jobs = summary?.jobs ?? { total: 0 };
    return Object.entries(jobs)
      .filter(([key, value]) => key !== "total" && value > 0)
      .map(([key, value]) => ({ name: key, value }));
  }, [summary]);

  const emailSplit = useMemo(
    () =>
      summary
        ? [
            { name: "Has email", value: summary.withEmail },
            { name: "No email", value: Math.max(0, summary.leads - summary.withEmail) },
          ]
        : [],
    [summary]
  );
  const phoneSplit = useMemo(
    () =>
      summary
        ? [
            { name: "Has phone", value: summary.withPhone },
            { name: "No phone", value: Math.max(0, summary.leads - summary.withPhone) },
          ]
        : [],
    [summary]
  );

  /** Busiest chunks first; everything past the cut becomes one "Others" bar. */
  const leadsByChunk = useMemo(() => {
    const sorted = [...chunks].sort((a, b) => b.leads - a.leads);
    const top = sorted.slice(0, 20).map((c) => ({ name: c.label, leads: c.leads }));
    const rest = sorted.slice(20).reduce((sum, c) => sum + c.leads, 0);
    return rest > 0 ? [...top, { name: "Others", leads: rest }] : top;
  }, [chunks]);

  // Chunk order is run order (campaign_index); jobs store no finish time.
  const tilesByChunk = useMemo(
    () =>
      chunks.map((c) => ({
        name: c.label,
        finished: c.tilesFinished,
        unfinished: Math.max(0, c.tilesPlanned - c.tilesFinished),
      })),
    [chunks]
  );
  const cumulative = useMemo(() => {
    let run = 0;
    return chunks.map((c) => {
      run += c.leads;
      return { name: c.label, leads: run };
    });
  }, [chunks]);

  const axis = { fontSize: 11, fill: p.muted };
  const tooltip = chartTooltip(p);
  const exportPdf = async () => {
    if (!selected) return;
    setExporting(true);
    try {
      const r = await api.exportCampaignPdf(selected);
      if (r) toast.success(`Report saved: ${r.path}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const empty = (text: string) => (
    <p className="py-10 text-center text-xs text-muted-foreground">{text}</p>
  );

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight">Analytics</h1>
          <p className="text-xs text-muted-foreground">
            How your campaigns went, from the runs already stored on this machine.
          </p>
        </header>

        <div className="max-w-sm space-y-1">
          <Label className="text-xs">Campaign</Label>
          <Select
            value={selected ?? NONE_SELECTED}
            onValueChange={(v) => setSelected(v === NONE_SELECTED ? null : v)}
          >
            <SelectTrigger className="h-9 text-xs">
              <SelectValue placeholder="Select Campaign" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE_SELECTED} className="text-xs">
                Select Campaign
              </SelectItem>
              {(campaigns.data ?? []).map((c) => (
                <SelectItem key={c.id} value={c.id} className="text-xs">
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {(campaigns.data?.length ?? 0) === 0 &&
          empty("No campaigns yet. Start one on the Campaigns screen.")}
        {!selected && (campaigns.data?.length ?? 0) > 0 && empty("Pick a campaign to see its numbers.")}

        {selected && summary && (
          <>
            <section className="flex flex-wrap items-center gap-2 rounded-(--radius-card) bg-(--color-fill-1) px-4 py-3">
              <span className="text-sm font-medium">{summary.name}</span>
              <StatusBadge status={summary.status} />
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {num(summary.tilesDone)}/{num(summary.tilesTotal)} tiles
              </span>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                disabled={exporting}
                onClick={() => void exportPdf()}
              >
                <FileDown className="h-3 w-3" /> {exporting ? "Exporting…" : "Export to PDF"}
              </Button>
            </section>
            <div className="grid gap-3 sm:grid-cols-4 lg:grid-cols-8">
              <Stat label="Leads" value={num(summary.leads)} />
              <Stat
                label="With email"
                value={num(summary.withEmail)}
                sub={`${share(summary.withEmail, summary.leads)} of leads`}
              />
              <Stat
                label="With phone"
                value={num(summary.withPhone)}
                sub={`${share(summary.withPhone, summary.leads)} of leads`}
              />
              <Stat
                label="Coverage"
                value={share(summary.tilesDone, summary.tilesTotal)}
                sub={`${num(summary.tilesDone)} of ${num(summary.tilesTotal)} tiles`}
              />
              <Stat
                label="Completeness"
                value={h ? `${h.completenessScore}%` : "—"}
                sub="title, address, phone, website"
              />
              <Stat label="Missing phone" value={h ? `${h.missingPhonePct}%` : "—"} />
              <Stat label="Missing website" value={h ? `${h.missingWebsitePct}%` : "—"} />
              <Stat
                label="Yield per tile"
                value={h ? h.avgResultsPerTile.toFixed(1) : "—"}
                sub="results per finished tile"
              />
              <Stat
                label="Flagged leads"
                value={h ? num(h.flaggedLeads) : "—"}
                sub="website could not be read"
              />
              <Stat label="Duplicates skipped" value={h ? num(h.duplicatesSkipped) : "—"} />
              <Stat label="Skipped leads" value={h ? num(h.skippedLeads) : "—"} sub="not finished" />
            </div>

            {health.isLoading && empty("Loading campaign numbers…")}
            {health.isError && empty("Could not read this campaign's numbers.")}

            {h && (
              <>
                <div className="grid gap-3 lg:grid-cols-3">
                  <Panel title="Chunk states">
                    {states.length === 0 ? (
                      empty("No chunks in this campaign.")
                    ) : (
                      <Donut
                        data={states}
                        colors={states.map((s) => statePaint(s.name, p))}
                        p={p}
                      />
                    )}
                  </Panel>
                  <Panel title="Email coverage" hint={share(summary.withEmail, summary.leads)}>
                    {summary.leads === 0 ? (
                      empty("No leads yet.")
                    ) : (
                      <Donut
                        data={emailSplit}
                        colors={[
                          { fill: p.accent, opacity: 0.9 },
                          { fill: p.muted, opacity: 0.35 },
                        ]}
                        p={p}
                      />
                    )}
                  </Panel>
                  <Panel title="Phone coverage" hint={share(summary.withPhone, summary.leads)}>
                    {summary.leads === 0 ? (
                      empty("No leads yet.")
                    ) : (
                      <Donut
                        data={phoneSplit}
                        colors={[
                          { fill: p.accent, opacity: 0.9 },
                          { fill: p.muted, opacity: 0.35 },
                        ]}
                        p={p}
                      />
                    )}
                  </Panel>
                </div>
                <div className="grid gap-3 lg:grid-cols-2">
                  <Panel title="Leads per chunk" hint="busiest first, top 20">
                    {leadsByChunk.length === 0 ? (
                      empty("No chunk data yet.")
                    ) : (
                      <ResponsiveContainer width="100%" height={240}>
                        <BarChart
                          data={leadsByChunk}
                          margin={{ top: 4, right: 8, left: -12, bottom: 4 }}
                        >
                          <CartesianGrid stroke={p.rule} vertical={false} />
                          <XAxis
                            dataKey="name"
                            tick={leadsByChunk.length <= 12 ? axis : false}
                            stroke={p.rule}
                          />
                          <YAxis tick={axis} stroke={p.rule} allowDecimals={false} />
                          <Tooltip {...tooltip} cursor={{ fill: p.rule, fillOpacity: 0.25 }} />
                          <Bar dataKey="leads" name="Leads" fill={p.accent} radius={[3, 3, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </Panel>
                  <Panel title="Tiles per chunk" hint="finished and unfinished, run order">
                    <ResponsiveContainer width="100%" height={240}>
                      <BarChart
                        data={tilesByChunk}
                        margin={{ top: 4, right: 8, left: -12, bottom: 4 }}
                      >
                        <CartesianGrid stroke={p.rule} vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={tilesByChunk.length <= 12 ? axis : false}
                          stroke={p.rule}
                        />
                        <YAxis tick={axis} stroke={p.rule} allowDecimals={false} />
                        <Tooltip {...tooltip} cursor={{ fill: p.rule, fillOpacity: 0.25 }} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar dataKey="finished" name="Finished" stackId="t" fill={p.accent} />
                        <Bar
                          dataKey="unfinished"
                          name="Unfinished"
                          stackId="t"
                          fill={p.muted}
                          fillOpacity={0.4}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </Panel>
                </div>

                <Panel title="Leads recovered across chunks" hint="cumulative, in run order">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={cumulative} margin={{ top: 4, right: 8, left: -12, bottom: 4 }}>
                      <CartesianGrid stroke={p.rule} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={cumulative.length <= 12 ? axis : false}
                        stroke={p.rule}
                      />
                      <YAxis tick={axis} stroke={p.rule} allowDecimals={false} />
                      <Tooltip {...tooltip} />
                      <Line
                        type="monotone"
                        dataKey="leads"
                        name="Leads (cumulative)"
                        stroke={p.accent}
                        strokeWidth={2}
                        dot={cumulative.length <= 40}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </Panel>
                <Panel
                  title="Per chunk"
                  hint={`${chunks.length} chunk${chunks.length === 1 ? "" : "s"}`}
                >
                  <div className="max-h-96 overflow-auto">
                    <table className="w-full text-xs tabular-nums">
                      <thead className="sticky top-0 bg-(--color-fill-1) text-left text-muted-foreground">
                        <tr>
                          <th className="py-1.5 pr-3 font-medium">Chunk</th>
                          <th className="py-1.5 pr-3 font-medium">Status</th>
                          <th className="py-1.5 pr-3 text-right font-medium">Tiles</th>
                          <th className="py-1.5 pr-3 text-right font-medium">Leads</th>
                          <th className="py-1.5 pr-3 text-right font-medium">Email</th>
                          <th className="py-1.5 pr-3 text-right font-medium">Phone</th>
                          <th className="py-1.5 pr-3 text-right font-medium">Complete</th>
                          <th className="py-1.5 text-right font-medium">Flagged</th>
                        </tr>
                      </thead>
                      <tbody>
                        {chunks.map((c) => (
                          <tr key={c.jobId} className="border-t">
                            <td className="py-1.5 pr-3">{c.label}</td>
                            <td className="py-1.5 pr-3">
                              <StatusBadge status={c.status} />
                            </td>
                            <td className="py-1.5 pr-3 text-right">
                              {c.tilesFinished}/{c.tilesPlanned}
                            </td>
                            <td className="py-1.5 pr-3 text-right">{num(c.leads)}</td>
                            <td className="py-1.5 pr-3 text-right">{num(c.withEmail)}</td>
                            <td className="py-1.5 pr-3 text-right">{num(c.withPhone)}</td>
                            <td className="py-1.5 pr-3 text-right">{c.completenessScore}%</td>
                            <td className="py-1.5 text-right">{num(c.flaggedLeads)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>

                <p className="text-[11px] text-muted-foreground">
                  Read from what the run already stored. Duplicates skipped counts only from the version
                  that added the counter, so older jobs show 0. A job with no leads reports zeros, not
                  errors. Jobs store no finish time, so the line follows chunk run order, not the clock.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
