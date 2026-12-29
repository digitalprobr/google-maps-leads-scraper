import { ArrowLeftRight, Check, Download, Loader2, TriangleAlert, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { api, onEvent } from "@/lib/wails";
import type { TransferExportSummary, TransferImportSummary, TransferProgress } from "@/lib/wails";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * One file out, one file in. The other machine picks up every unfinished scan
 * from its checkpoint and waits for a Resume click; the keychain-sealed secrets
 * are the one thing that cannot follow.
 */
export function TransferCard() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [exported, setExported] = useState<TransferExportSummary | null>(null);
  const [imported, setImported] = useState<TransferImportSummary | null>(null);
  const [includeResults, setIncludeResults] = useState(true);
  const [includeIdentities, setIncludeIdentities] = useState(false);

  useEffect(
    () =>
      onEvent("transfer:progress", (data: unknown) => {
        setProgress(data as TransferProgress);
      }),
    []
  );

  const createFile = async () => {
    setBusy("export");
    setExported(null);
    setImported(null);
    try {
      const res = await api.exportTransfer({ includeResults, includeIdentities });
      if (!res) return; // the save dialog was cancelled
      setExported(res);
      toast.success(`Transfer file written (${formatBytes(res.bytes)})`);
    } catch (err) {
      toast.error(`Could not write the transfer file: ${errorMessage(err)}`);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const restoreFile = async () => {
    setBusy("import");
    setExported(null);
    setImported(null);
    try {
      const res = await api.importTransfer();
      if (!res) return; // the open dialog was cancelled
      setImported(res);
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["campaigns"] });
      toast.success(
        res.resumeReady
          ? `Restored ${res.newJobs} jobs — ${res.resumeReady} ready to resume`
          : `Restored ${res.newJobs} jobs`
      );
    } catch (err) {
      toast.error(`Restore failed: ${errorMessage(err)}`);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const summary = exported ?? imported;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <ArrowLeftRight className="h-3.5 w-3.5" />
          Move to Another Machine
        </CardTitle>
        <CardDescription className="text-xs">
          Jobs, their tile-by-tile checkpoints, results and settings into one file. On the other
          computer, restore it and every unfinished scan is waiting in Jobs with the leads it
          already had.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-xs">
            <Checkbox
              checked={includeResults}
              onCheckedChange={(v) => setIncludeResults(v === true)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Result files</span> — each job&apos;s CSV and tile log,
              so a resumed scan keeps appending where it left off.
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs">
            <Checkbox
              checked={includeIdentities}
              onCheckedChange={(v) => setIncludeIdentities(v === true)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Browser identities</span> — the warm Google cookie jars
              per exit, so the other machine skips warming up. Off by default: whoever holds this
              file then holds those sessions.
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => void createFile()} disabled={busy !== null}>
            {busy === "export" ? <Loader2 className="motion-safe:animate-spin" /> : <Download />}
            {busy === "export" ? "Writing…" : "Create Transfer File"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void restoreFile()}
            disabled={busy !== null}
          >
            {busy === "import" ? <Loader2 className="motion-safe:animate-spin" /> : <Upload />}
            {busy === "import" ? "Restoring…" : "Restore from Transfer File"}
          </Button>
        </div>

        {busy && progress && (
          <p className="text-xs text-muted-foreground">
            {progress.done}/{progress.total} · {progress.step}
          </p>
        )}

        {summary && (
          <div className="space-y-2 border-t border-[var(--color-rule)] pt-3">
            {exported && (
              <p className="flex flex-wrap items-center gap-2 text-xs">
                <Check className="h-3.5 w-3.5 text-success" />
                <code className="font-mono">{exported.file.split(/[\\/]/).pop()}</code>
                <Badge variant="outline">{formatBytes(exported.bytes)}</Badge>
                <span className="text-muted-foreground">
                  {exported.counts.jobs} jobs · {exported.counts.leads.toLocaleString()} leads ·{" "}
                  {exported.counts.tilesDone.toLocaleString()}/
                  {exported.counts.tilesTotal.toLocaleString()} tiles searched
                </span>
              </p>
            )}
            {imported && (
              <p className="flex flex-wrap items-center gap-2 text-xs">
                <Check className="h-3.5 w-3.5 text-success" />
                Restored {imported.newJobs} new job{imported.newJobs === 1 ? "" : "s"}
                {imported.existingJobs > 0 ? ` (${imported.existingJobs} already here)` : ""} ·{" "}
                {imported.resumeReady} ready to resume · {imported.filesWritten} result files
                <span className="text-muted-foreground">from version {imported.createdWith}</span>
              </p>
            )}
            <ul className="space-y-1">
              {summary.notes.map((note) => (
                <li key={note} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  {/keychain|Secrets do not travel|still running|already on this machine|credentials|Anyone holding/i.test(
                    note
                  ) ? (
                    <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-warning" />
                  ) : (
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--color-rule)]" />
                  )}
                  <span>{note}</span>
                </li>
              ))}
            </ul>
            {imported && (
              <p className="text-xs">
                Open <strong>Jobs</strong> and press Resume — the checkpoint says which tiles and
                leads are already done, so nothing is scraped twice.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
