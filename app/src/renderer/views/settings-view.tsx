import {
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import kasaroMark from "@/assets/kasaro-mark.svg";
import { PluginsSettings } from "@/components/plugins-settings";
import { TransferCard } from "@/components/transfer-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTheme } from "@/hooks/use-theme";
import { api, onEvent } from "@/lib/wails";
import type { KasaroConnect, KasaroSettings, SelectorStat } from "@/lib/wails";
import { cn } from "@/lib/utils";

export function SettingsView() {
  const { theme, setTheme } = useTheme();

  const [pwInstalled, setPwInstalled] = useState<boolean | null>(null);
  const [pwInstalling, setPwInstalling] = useState(false);
  const [selectorHealth, setSelectorHealth] = useState<SelectorStat[] | null>(null);
  const [updateState, setUpdateState] = useState<
    "idle" | "checking" | "available" | "downloading" | "downloaded" | "error"
  >("idle");
  const [updateVersion, setUpdateVersion] = useState("");
  // True when this build cannot install an update itself (unsigned macOS): offer the download page.
  const [updateManual, setUpdateManual] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [downloadPercent, setDownloadPercent] = useState(0);
  const [appInfo, setAppInfo] = useState<Record<string, string>>({});

  useEffect(() => {
    api
      .checkPlaywrightInstalled()
      .then(setPwInstalled)
      .catch(() => setPwInstalled(null));
    api
      .getAppInfo()
      .then(setAppInfo)
      .catch(() => setAppInfo({}));
    api
      .getSelectorHealth()
      .then(setSelectorHealth)
      .catch(() => setSelectorHealth(null));

    const unsub = onEvent("updater:status", (data: unknown) => {
      const s = data as {
        status: string;
        version?: string;
        message?: string;
        percent?: number;
        manual?: boolean;
      };
      switch (s.status) {
        case "checking":
          setUpdateState("checking");
          break;
        case "available":
          setUpdateState("available");
          setUpdateVersion(s.version || "");
          setUpdateManual(!!s.manual);
          break;
        case "not-available":
          setUpdateState("idle");
          toast.success("You're on the latest version");
          break;
        case "downloading":
          setUpdateState("downloading");
          setDownloadPercent(Math.round(s.percent || 0));
          break;
        case "downloaded":
          setUpdateState("downloaded");
          setUpdateVersion(s.version || "");
          toast.success(`Update v${s.version} downloaded. Click install to apply it`);
          break;
        case "error":
          setUpdateState("error");
          setUpdateError(s.message || "Unknown error");
          setUpdateManual(!!s.manual);
          if (s.version) setUpdateVersion(s.version);
          break;
      }
    });
    return unsub;
  }, []);

  const installPlaywright = async () => {
    setPwInstalling(true);
    try {
      await api.installPlaywright();
      setPwInstalled(true);
    } catch (err) {
      toast.error(`Browser install failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPwInstalling(false);
    }
  };

  const openDataFolder = async () => {
    try {
      await api.openDataFolder();
    } catch (err) {
      toast.error(
        `Failed to open data folder: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleCheckUpdate = async () => {
    setUpdateState("checking");
    setUpdateError("");
    try {
      const res = await api.checkForUpdate();
      if (!res.triggered) {
        setUpdateState("idle");
        toast.info("Update checks are disabled in development mode");
      }
    } catch (err) {
      setUpdateState("error");
      setUpdateError(String(err));
    }
  };

  const handleInstallUpdate = async () => {
    try {
      await api.installUpdate();
    } catch (err) {
      toast.error(`Failed to install update: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-2xl px-6 py-6">
        <h1 className="mb-6 text-xl font-bold tracking-tight">Settings</h1>

        <div className="space-y-5">
          {/* Appearance */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Appearance</CardTitle>
              <CardDescription className="text-xs">Choose your theme</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-3">
                {(["light", "dark"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setTheme(t)}
                    aria-pressed={theme === t}
                    className={cn(
                      "flex items-center gap-2.5 rounded-[var(--radius-control)] border px-4 py-3 text-sm font-medium transition-colors duration-[var(--dur-micro)] cursor-pointer",
                      theme === t
                        ? "border-[var(--color-accent)] bg-[var(--tint-accent)] text-[var(--text-accent)]"
                        : "border-[var(--color-rule)] bg-[var(--color-paper-3)] text-foreground hover:bg-[var(--color-fill-1)]"
                    )}
                  >
                    {t === "light" ? (
                      <Sun className="h-[15px] w-[15px]" />
                    ) : (
                      <Moon className="h-[15px] w-[15px]" />
                    )}
                    <span>{t === "light" ? "Platform (light)" : "Night (dark)"}</span>
                    {theme === t && <Check className="ml-auto h-[15px] w-[15px]" />}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Browser */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Browser</CardTitle>
              <CardDescription className="text-xs">
                Used for Google sessions and for websites that need JavaScript.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm">
                {appInfo.browser === "system-chrome" ? (
                  <>
                    <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--tint-success)] text-[var(--text-success)]">
                      <Check className="h-3.5 w-3.5" />
                    </span>
                    <span>Google Chrome found and used automatically (recommended)</span>
                  </>
                ) : pwInstalled === null ? (
                  <span className="text-muted-foreground">Checking…</span>
                ) : pwInstalled ? (
                  <span className="text-warning">
                    Using the built-in browser. Install Google Chrome for fewer blocks: Google can
                    recognise the built-in one as automated.
                  </span>
                ) : (
                  <span className="text-warning">
                    No browser found. Install Google Chrome, or the built-in one.
                  </span>
                )}
              </div>
              {appInfo.browser !== "system-chrome" && !pwInstalled && (
                <Button size="sm" onClick={() => void installPlaywright()} disabled={pwInstalling}>
                  {pwInstalling ? <Loader2 className="motion-safe:animate-spin" /> : <Download />}
                  {pwInstalling ? "Installing…" : "Install built-in"}
                </Button>
              )}
            </CardContent>
          </Card>

          {/* Avoiding blocks */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Avoiding blocks</CardTitle>
              <CardDescription className="text-xs">
                Google limits how fast one internet connection can search. Progress is always saved.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="list-disc space-y-1.5 pl-4 text-xs text-muted-foreground">
                <li>Start small: one keyword and a 1 to 3 km radius, and watch the tile map.</li>
                <li>
                  Amber tiles mean Google is pushing back (a 429 or a CAPTCHA). The job pauses
                  itself and resumes automatically after a cool-down of 20 to 60 minutes; retrying
                  sooner makes the block last longer.
                </li>
                <li>
                  Home or office internet works best; a VPN is worse; cloud servers get blocked
                  fast.
                </li>
                <li>
                  For big or daily jobs add rotating residential proxies (the Proxies card below),
                  ideally in the country you are scraping. Website checks go direct (not through
                  proxies), which saves proxy bandwidth.
                </li>
                <li>
                  Keep Google Chrome installed: it is much harder to tell apart from a person.
                </li>
                <li>
                  Pausing, quitting or a crash never loses work: Resume continues from the last
                  tile.
                </li>
              </ul>
            </CardContent>
          </Card>

          {/* Default proxy pool */}
          <ProxiesCard />

          {/* Plugins: engines, exporters, MCP, detector check */}
          <h2 className="pt-2 text-sm font-semibold tracking-tight">Plugins</h2>
          <PluginsSettings />

          {/* Data */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Data</CardTitle>
              <CardDescription className="text-xs">
                Where your scraped results are stored
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="outline" size="sm" onClick={() => void openDataFolder()}>
                <FolderOpen />
                Open Data Folder
              </Button>
            </CardContent>
          </Card>

          {/* One file out, one file in — the scans continue on the other machine */}
          <TransferCard />

          {/* Updates */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Software Updates</CardTitle>
              <CardDescription className="text-xs">
                Version {appInfo.version ?? "…"}. Check for new versions or install a downloaded
                update.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCheckUpdate()}
                  disabled={updateState === "checking" || updateState === "downloading"}
                >
                  {updateState === "checking" ? (
                    <Loader2 className="motion-safe:animate-spin" />
                  ) : (
                    <RefreshCw />
                  )}
                  {updateState === "checking" ? "Checking…" : "Check for Updates"}
                </Button>
                {updateState === "downloaded" && (
                  <Button size="sm" onClick={() => void handleInstallUpdate()}>
                    <Download />
                    Install v{updateVersion}
                  </Button>
                )}
              </div>
              {updateState === "downloading" && (
                <p className="text-xs text-muted-foreground">
                  Downloading update… {downloadPercent}%
                </p>
              )}
              {updateState === "available" && updateManual && (
                <div className="space-y-2">
                  <p className="text-xs text-success">
                    Version {updateVersion} is available. This build is not code-signed, so macOS
                    cannot install it for you: download it and replace the app.
                  </p>
                  <Button size="sm" onClick={() => void api.openReleasePage(updateVersion)}>
                    <Download />
                    Download v{updateVersion}
                  </Button>
                </div>
              )}
              {updateState === "available" && !updateManual && (
                <p className="text-xs text-success">
                  Update v{updateVersion} available, downloading automatically
                </p>
              )}
              {updateState === "error" && <p className="text-xs text-destructive">{updateError}</p>}
              {updateState === "error" && updateManual && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void api.openReleasePage(updateVersion)}
                >
                  <Download />
                  Open the download page
                </Button>
              )}
            </CardContent>
          </Card>

          {/* Scraper Health */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Scraper Health</CardTitle>
              <CardDescription className="text-xs">
                How often each page selector still matches. A high miss rate means Google changed
                its markup.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {selectorHealth === null ? (
                <p className="text-xs text-muted-foreground">No telemetry available.</p>
              ) : selectorHealth.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No data yet. Run a scan and check back.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {selectorHealth.slice(0, 8).map((s) => {
                    const pct = Math.round(s.miss_rate * 100);
                    return (
                      <div
                        key={s.selector}
                        className="flex items-center justify-between gap-3 text-xs"
                      >
                        <code className="truncate bg-muted px-1.5 py-0.5 text-xs">
                          {s.selector}
                        </code>
                        <span
                          className={cn(
                            "shrink-0 tabular-nums",
                            pct >= 50
                              ? "text-destructive"
                              : pct >= 20
                                ? "text-warning"
                                : "text-muted-foreground"
                          )}
                        >
                          {pct}% missed of {s.hits + s.misses}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <p className="pb-2 text-center text-xs text-muted-foreground">
            Google Maps Leads Scraper {appInfo.version ?? ""}
          </p>
          {/* Sponsored placement. The referral code is what funds the listing, so it stays visible in the title. */}
          <p className="flex items-center justify-center gap-1.5 pb-2 text-center text-xs text-muted-foreground">
            Sponsored by
            <a
              href="https://kasaro.com/?ref=abdulaziz"
              target="_blank"
              rel="noreferrer sponsored"
              title="Kasaro residential proxies — referral link"
              className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"
            >
              <img src={kasaroMark} alt="" width={14} height={14} className="h-3.5 w-3.5" />
              Kasaro
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * The pool a job uses when it never named any proxies of its own. Saved in the
 * plugin settings file (owner-readable only), so a proxy URL keeps its password
 * as plainly as it does on any job that carries one.
 */
function ProxiesCard() {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [kasaro, setKasaro] = useState<KasaroSettings | null>(null);

  useEffect(() => {
    api.getPluginSettings().then(
      (s) => {
        const t = s.defaultProxies.join("\n");
        setText(t);
        setSaved(t);
        setKasaro(s.kasaro);
        setStatus("ready");
      },
      // Unreadable settings must not invite an edit that would overwrite them.
      () => setStatus("error")
    );
  }, []);

  const lines = (v: string) =>
    v
      .split("\n")
      .map((p) => p.trim())
      .filter(Boolean);

  const commit = async (patch?: Partial<KasaroSettings>) => {
    if (!patch && lines(text).join("\n") === lines(saved).join("\n")) return;
    try {
      const s = await api.savePluginSettings({
        defaultProxies: lines(text),
        ...(patch ? { kasaro: { ...kasaro!, ...patch } } : {}),
      });
      const t = s.defaultProxies.join("\n");
      setText(t);
      setSaved(t);
      setKasaro(s.kasaro);
      if (!patch)
        toast.success(
          s.defaultProxies.length
            ? `${s.defaultProxies.length} default proxies saved`
            : s.kasaro.enabled && s.kasaro.key
              ? "No pasted pool: jobs without their own proxies use Kasaro"
              : "No defaults: jobs without their own proxies scan direct"
        );
    } catch (err) {
      toast.error(`Could not save proxies: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const count = lines(text).length;
  const pool = kasaro?.enabled && kasaro.key ? kasaro : null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Proxies</CardTitle>
        <CardDescription className="text-xs">
          {status === "loading"
            ? "Loading…"
            : status === "error"
              ? "Could not read the saved list, so it is not editable here. Restart the app to try again."
              : count === 0
                ? pool
                  ? `Kasaro builds the pool: ${pool.sessions} session${pool.sessions === 1 ? "" : "s"}${
                      pool.target ? ` in ${pool.target}` : ", anywhere it has an exit"
                    }.`
                  : "No pool set: anything without its own list scans from this connection."
                : `${count} default prox${count === 1 ? "y" : "ies"}, rotated in turn and health-checked before a run starts.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <Label className="text-xs">Proxy list, one per line</Label>
        <Textarea
          rows={4}
          disabled={status !== "ready"}
          placeholder={"socks5://127.0.0.1:9050\nhttp://user:pass@proxy:8080"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => void commit()}
          className="text-xs"
        />
        <p className="text-xs text-muted-foreground">
          Campaign chunks and scans an agent starts take this pool when they name none. New Scan
          opens with it as well, so clearing it there still runs that one job direct. Anything
          pasted here beats the Kasaro key below.
        </p>
        {status === "ready" && kasaro && <KasaroPanel kasaro={kasaro} onSave={commit} />}
      </CardContent>
    </Card>
  );
}

/**
 * Kasaro residential proxies, from the one thing the service hands out: a key.
 *
 * There is no proxy list to fetch — every URL is the same gateway with the route
 * written into its username — so this stores the secret, the target and how many
 * sticky sessions a scan gets, and the app builds the URLs at job start. The key
 * comes back masked, so it is never shown again and never leaves the main
 * process.
 */
function KasaroPanel({
  kasaro,
  onSave,
}: {
  kasaro: KasaroSettings;
  onSave: (patch: Partial<KasaroSettings>) => Promise<void>;
}) {
  const [key, setKey] = useState(kasaro.key);
  const [target, setTarget] = useState(kasaro.target);
  const [sessions, setSessions] = useState(kasaro.sessions);
  const [connecting, setConnecting] = useState(false);
  const [result, setResult] = useState<KasaroConnect | null>(null);

  const save = async (patch: Partial<KasaroSettings> = {}) => {
    setResult(null);
    await onSave({ key, target, sessions, ...patch });
  };

  const connect = async () => {
    setConnecting(true);
    setResult(null);
    try {
      // Save what is on the screen first — the key and target live in the main
      // process, and a connect must test these values, not the last saved ones.
      await onSave({ key, target, sessions, enabled: true });
      setResult(await api.connectKasaro());
    } catch (err) {
      toast.error(`Kasaro connect failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConnecting(false);
    }
  };

  /** "2 blocked, 1 unreachable" — what the sessions that failed have in common. */
  const reasons = result
    ? Object.entries(result.reasons)
        .map(([reason, n]) => `${n} ${reason}`)
        .join(", ")
    : "";

  return (
    <div className="space-y-2 border-t border-[var(--color-rule)] pt-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <img src={kasaroMark} alt="" width={14} height={14} className="h-3.5 w-3.5" />
          <Label htmlFor="kasaro-key" className="text-xs">
            Kasaro residential proxies
          </Label>
        </div>
        <Switch
          id="kasaro-enabled"
          checked={kasaro.enabled}
          disabled={connecting}
          onCheckedChange={(enabled) => void save({ enabled })}
          aria-label="Use a Kasaro key for jobs without their own proxies"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        One key instead of a pasted pool: the app builds a rotating set of sticky sessions, each
        holding one residential exit while it stays online.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="kasaro-key" className="text-xs">
          Proxy key
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="kasaro-key"
            type="password"
            spellCheck={false}
            placeholder="rp1_…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onBlur={() => void save()}
            className="font-mono text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => void connect()}
            disabled={connecting || !(kasaro.enabled || key.trim())}
            title="Save this key, then send one request through each session a job would get"
          >
            {connecting ? <Loader2 className="motion-safe:animate-spin" /> : <RefreshCw />}
            {connecting ? "Connecting…" : "Connect"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Create one on the console&apos;s <strong>API keys</strong> page; it is shown once.{" "}
          <a
            href="https://kasaro.com/?ref=abdulaziz"
            target="_blank"
            rel="noreferrer sponsored"
            className="inline-flex items-center gap-0.5 text-foreground hover:underline"
          >
            Sign up <ExternalLink className="h-3 w-3" />
          </a>{" "}
          ·{" "}
          <a
            href="https://kasaro.com/docs/"
            target="_blank"
            rel="noreferrer"
            className="text-foreground hover:underline"
          >
            Docs
          </a>
        </p>
      </div>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="kasaro-target" className="text-xs">
            Target (optional)
          </Label>
          <Input
            id="kasaro-target"
            placeholder="US,GB · US-IL · region:EU"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            onBlur={() => void save()}
            className="text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="kasaro-sessions" className="text-xs">
            Sessions
          </Label>
          <Input
            id="kasaro-sessions"
            type="number"
            min={1}
            max={8}
            value={sessions}
            onChange={(e) => setSessions(Number(e.target.value))}
            onBlur={() => void save()}
            className="text-xs"
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        A two-letter word is always a country, so write <code>region:EU</code> for a continent.
        Blank targets any exit Kasaro has.
      </p>
      <p className="text-xs text-muted-foreground">
        Kasaro bills the traffic through these sessions, not the number of proxies, so every search
        a job makes spends the key&apos;s paid allowance. Remaining data shows in the console, and a
        job that runs it out stops with what the gateway said — <code>spend_limit_reached</code>.
      </p>
      {result && (
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs">
            <Badge
              variant={
                result.healthy === result.sessions
                  ? "success"
                  : result.healthy
                    ? "warning"
                    : "destructive"
              }
            >
              {result.healthy === result.sessions
                ? `connected ${result.healthy}/${result.sessions}`
                : result.healthy === 0
                  ? "none connected"
                  : `${result.healthy}/${result.sessions} connected`}
            </Badge>
            {reasons && <span className="truncate text-muted-foreground">{reasons}</span>}
            <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
              slowest {result.slowestMs} ms
            </span>
          </div>
          <code className="block truncate text-xs">{result.example}</code>
          <p className="text-xs text-muted-foreground">
            {result.healthy > 0
              ? "One request through each sticky session a job built from this key would get. That the key works is shown here; a job still checks its own sessions when it starts, and Google can flag an exit mid-run."
              : `No session got through${result.detail ? `: the gateway said ${result.detail}` : ""}. "auth" means the key is wrong, expired or revoked; "blocked" means Google already flags those exits; "unreachable" means the gateway or the target was not reachable.`}
          </p>
        </div>
      )}
    </div>
  );
}
