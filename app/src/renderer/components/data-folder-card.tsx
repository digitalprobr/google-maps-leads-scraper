import { Check, FolderOpen, HardDrive, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/wails";
import type { DataDirPick, DataLocationInfo } from "@/lib/wails";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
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

/** Just the last part of a path, so a long volume name does not push the row apart. */
function folderName(dir: string): string {
  const parts = dir.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

/**
 * The folder the databases live in, and a way to point the app at another one.
 *
 * Two rules shape this card. Switching is a pointer, not a move: the work stays
 * where it was, and the transfer file is what carries it. And the change cannot
 * take effect while the app is running, because the databases are opened once at
 * startup — so the card says "restart" instead of pretending it applied.
 */
export function DataFolderCard() {
  const [loc, setLoc] = useState<DataLocationInfo | null>(null);
  const [pending, setPending] = useState<DataDirPick | null>(null);
  const [busy, setBusy] = useState<"pick" | "apply" | "restart" | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .getDataLocation()
      .then(setLoc)
      .catch((err) => setError(errorMessage(err)));
  }, []);

  const openFolder = async () => {
    try {
      await api.openDataFolder();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const choose = async () => {
    setBusy("pick");
    setError("");
    try {
      const picked = await api.pickDataDir();
      if (!picked) return; // the dialog was cancelled
      if (!picked.check.ok) {
        // The folder was refused rather than applied; say why and change nothing.
        setError(picked.check.reason);
        return;
      }
      setPending(picked);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!pending) return;
    setBusy("apply");
    setError("");
    try {
      const res = await api.applyDataDir(pending.dir);
      setPending(null);
      setApplied(res.dir);
      toast.success("Folder recorded — restart to use it");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const restart = async () => {
    setBusy("restart");
    try {
      await api.restartApp();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  const sourceLabel =
    loc?.source === "env"
      ? "from GMAPS_DATA_DIR"
      : loc?.source === "chosen"
        ? "chosen in Settings"
        : "built-in";

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <HardDrive className="h-3.5 w-3.5" />
          Data Folder
        </CardTitle>
        <CardDescription className="text-xs">
          Where the jobs, checkpoints, leads and settings are kept. Point it at a drive or a shared
          folder to work from more than one place.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loc && (
          <div className="space-y-1">
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <code className="font-mono break-all">{loc.dir}</code>
              <Badge variant={loc.source === "default" ? "secondary" : "outline"}>
                {sourceLabel}
              </Badge>
            </p>
            {loc.source !== "default" && loc.needsRestart && !applied && (
              <p className="text-xs text-muted-foreground">
                Recorded choice. The app reopens it at startup.
              </p>
            )}
          </div>
        )}

        {loc?.note && (
          <p className="flex items-start gap-2 text-xs text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{loc.note}</span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => void openFolder()}>
            <FolderOpen />
            Open Results Folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void choose()}
            disabled={busy !== null}
          >
            {busy === "pick" ? <Loader2 className="motion-safe:animate-spin" /> : null}
            {busy === "pick" ? "Reading…" : "Change Folder…"}
          </Button>
        </div>

        {applied && (
          <div className="space-y-2 border-t border-[var(--color-rule)] pt-3">
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <Check className="h-3.5 w-3.5 text-success" />
              Next start will use <code className="font-mono">{applied}</code>
            </p>
            <p className="text-xs text-muted-foreground">
              Nothing was copied. {folderName(applied)} is only where the app looks; the work you
              have here stays in its own folder. To bring jobs along, make a transfer file before
              the restart and restore it after.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" onClick={() => void restart()} disabled={busy === "apply"}>
                {busy === "restart" ? (
                  <Loader2 className="motion-safe:animate-spin" />
                ) : (
                  <RotateCcw />
                )}
                {busy === "restart" ? "Restarting…" : "Restart Now"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setApplied(null)}
                disabled={busy !== null}
              >
                Later
              </Button>
            </div>
          </div>
        )}

        {pending && (
          <div className="space-y-2 border-t border-[var(--color-rule)] pt-3">
            <p className="text-xs">
              Use <code className="font-mono break-all">{pending.dir}</code> for the jobs,
              checkpoints, leads and settings?
            </p>
            <p className="text-xs text-muted-foreground">
              {pending.peek.databases.length === 0
                ? "There is no database in that folder yet, so the app starts an empty job list there."
                : `That folder holds ${pending.peek.jobs} job${pending.peek.jobs === 1 ? "" : "s"} (${pending.peek.waiting} waiting to resume), ${pending.peek.leads.toLocaleString()} leads, ${formatBytes(pending.peek.bytes)} across ${pending.peek.databases.length} databases.`}
              {pending.peek.error && ` (reading it said: ${pending.peek.error})`}
            </p>
            <p className="text-xs text-muted-foreground">
              Nothing is copied — your current jobs stay where they are. Carry them with a transfer
              file, before the restart here and a restore after.
            </p>
            {pending.running > 0 && (
              <p className="flex items-start gap-2 text-xs text-warning">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {pending.running} scan{pending.running === 1 ? "" : "s"} would be paused by the
                  restart, and pick up from their checkpoints when you resume them.
                </span>
              </p>
            )}
            {pending.check.isDefault && (
              <p className="text-xs text-muted-foreground">
                That is the built-in folder, so this clears the recorded choice.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" onClick={() => void apply()} disabled={busy !== null}>
                {busy === "apply" ? <Loader2 className="motion-safe:animate-spin" /> : null}
                {busy === "apply" ? "Recording…" : "Use This Folder"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setPending(null)}
                disabled={busy !== null}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {error && (
          <p className="flex items-start gap-2 text-xs text-destructive">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
