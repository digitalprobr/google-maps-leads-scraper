/** Results: every campaign row with per-campaign CSV and GeoJSON export. */
import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Globe, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/wails";
import { relativeTime } from "@/lib/utils";

export function StatusBadge({ status }: { status: string }) {
  const variant =
    status === "completed"
      ? "success"
      : status === "running" || status === "pending"
        ? "default"
        : status === "queued"
          ? "secondary"
          : status === "failed" || status === "error"
            ? "destructive"
            : status === "paused" || status === "interrupted"
              ? "warning"
              : "outline";
  return <Badge variant={variant}>{status}</Badge>;
}

export function ResultsView() {
  const { data: campaigns, isLoading, isFetching } = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => api.listCampaigns(),
    refetchInterval: 5000,
  });

  const [busy, setBusy] = useState<Set<string>>(new Set());

  const exportCsv = async (id: string) => {
    setBusy((prev) => new Set([...prev, id]));
    try {
      const r = await api.exportCampaign(id);
      if (r)
        toast.success(
          `Exported ${r.count} leads (${r.duplicatesRemoved} duplicates removed, ${r.outsideArea} outside the area left out)`,
        );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const exportGeoJson = async (id: string) => {
    setBusy((prev) => new Set([...prev, id]));
    try {
      const r = await api.exportCampaignGeoJson(id);
      if (r) {
        const skippedNote = r.skipped > 0 ? `, ${r.skipped} without coordinates omitted` : "";
        toast.success(
          `Exported ${r.count} GeoJSON features (${r.duplicatesRemoved} duplicates removed, ${r.outsideArea} outside the area left out${skippedNote})`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };


  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b px-6 py-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Results</h1>
          <p className="text-xs text-muted-foreground">
            All campaigns and their per-campaign exports.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={isFetching}>
            {isFetching ? <Loader2 className="motion-safe:animate-spin" /> : <FileText />}
            Refresh
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-auto px-6 py-5">
        {isLoading ? (
          <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
            <Loader2 className="mr-2 motion-safe:animate-spin" />
            Loading campaigns…
          </div>
        ) : !campaigns || campaigns.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-(--radius-card) bg-(--color-fill-2)">
              <FileText className="h-6 w-6 text-(--color-muted)" />
            </div>
            <p className="text-sm font-medium">No campaigns yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Create a campaign in the Campaigns view to see results here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-(--radius-card) bg-card shadow-(--shadow-card)">
            <Table className="min-w-190">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-xs">Name</TableHead>
                  <TableHead className="text-xs">Started</TableHead>
                  <TableHead className="text-xs">Status</TableHead>
                  <TableHead className="text-xs">Results</TableHead>
                  <TableHead className="text-xs">Tiles</TableHead>
                  <TableHead className="text-right text-xs">Export</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">
                      <span className="truncate block">{c.name}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {relativeTime(c.created)}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={c.status} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                      <span className="text-foreground">{c.leads}</span> leads, {c.withEmail} ✉
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                      {c.jobs.total > 0 ? (
                        <>
                          {c.jobs.completed ?? 0} of {c.jobs.total} chunks done
                        </>
                      ) : (
                        "n/a"
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={busy.has(c.id) || c.leads === 0}
                          onClick={() => void exportCsv(c.id)}
                          title="Export CSV"
                        >
                          {busy.has(c.id) ? (
                            <Loader2 className="h-3 w-3 motion-safe:animate-spin" />
                          ) : (
                            <Download className="h-3 w-3" />
                          )}
                          CSV
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={busy.has(c.id) || c.leads === 0}
                          onClick={() => void exportGeoJson(c.id)}
                          title="Export GeoJSON"
                        >
                          {busy.has(c.id) ? (
                            <Loader2 className="h-3 w-3 motion-safe:animate-spin" />
                          ) : (
                            <Globe className="h-3 w-3" />
                          )}
                          GeoJSON
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
