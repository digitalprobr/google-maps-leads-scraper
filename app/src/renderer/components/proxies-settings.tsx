import { ChevronDown, ExternalLink, Loader2, PlugZap, PowerOff } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import kasaroMark from "@/assets/kasaro-mark.svg";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/wails";
import type { KasaroConnect, KasaroSettings } from "@/lib/wails";

/**
 * The two ways a job that names no proxies of its own gets an exit: one Kasaro
 * key the app turns into sticky sessions, or a pool pasted here. Both live in
 * the plugin settings file; the key stays in the main process and comes back
 * masked, so it is never shown again.
 */
export function ProxiesSettings() {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [pool, setPool] = useState("");
  const [savedPool, setSavedPool] = useState("");
  const [kasaro, setKasaro] = useState<KasaroSettings | null>(null);
  const [key, setKey] = useState("");
  const [target, setTarget] = useState("");
  const [sessions, setSessions] = useState(4);
  const [connecting, setConnecting] = useState(false);
  const [result, setResult] = useState<KasaroConnect | null>(null);

  useEffect(() => {
    api.getPluginSettings().then(
      (s) => {
        setPool(s.defaultProxies.join("\n"));
        setSavedPool(s.defaultProxies.join("\n"));
        setKasaro(s.kasaro);
        setKey(s.kasaro.key);
        setTarget(s.kasaro.target);
        setSessions(s.kasaro.sessions);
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

  const savePool = async () => {
    if (lines(pool).join("\n") === lines(savedPool).join("\n")) return;
    try {
      const s = await api.savePluginSettings({ defaultProxies: lines(pool) });
      setPool(s.defaultProxies.join("\n"));
      setSavedPool(s.defaultProxies.join("\n"));
      toast.success(
        s.defaultProxies.length
          ? `${s.defaultProxies.length} default prox${s.defaultProxies.length === 1 ? "y" : "ies"} saved`
          : "No pasted pool: jobs without their own proxies use the Kasaro key or scan direct"
      );
    } catch (err) {
      toast.error(`Could not save proxies: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /**
   * Writes what is on the screen and returns what the main process kept, so a
   * value it refused (a session count over 8, say) shows itself corrected.
   */
  const saveKasaro = async (patch?: Partial<KasaroSettings>) => {
    try {
      const s = await api.savePluginSettings({
        defaultProxies: lines(pool),
        kasaro: { ...kasaro!, key, target, sessions, ...patch },
      });
      setKasaro(s.kasaro);
      setKey(s.kasaro.key);
      setTarget(s.kasaro.target);
      setSessions(s.kasaro.sessions);
      // A connect tested the route as it was then; changing it says nothing about the new one.
      setResult(null);
      return s.kasaro;
    } catch (err) {
      toast.error(
        `Could not save the proxy key: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  };

  /**
   * The whole setup in one click: store the key as it stands, switch Kasaro on,
   * and send one request through each session a job built from it would get.
   */
  const connect = async () => {
    setConnecting(true);
    setResult(null);
    try {
      // The key and target live in the main process, so a connect must test
      // these values rather than the last saved ones.
      if (!(await saveKasaro({ enabled: true }))) return;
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

  const editable = status === "ready";
  const inUse = !!kasaro?.enabled && !!kasaro.key;
  const count = lines(pool).length;
  const routeNote = `${sessions} sticky session${sessions === 1 ? "" : "s"}${
    target ? ` in ${target}` : " to any exit Kasaro has"
  }`;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <img src={kasaroMark} alt="" width={14} height={14} className="h-3.5 w-3.5" />
            Kasaro residential proxies
          </CardTitle>
          <CardDescription className="text-xs">
            {status === "loading"
              ? "Loading…"
              : status === "error"
                ? "Could not read the saved settings, so nothing here is editable. Restart the app to try again."
                : inUse
                  ? result && !result.healthy
                    ? `Switched on, but no session got through${result.detail ? ` (${result.detail})` : ""} — check the key or the target.`
                    : `In use: a job that names no proxies of its own gets ${routeNote}.`
                  : kasaro?.key
                    ? "A key is saved but not in use. Press Connect to test it and put it to work."
                    : "Paste the key from your Kasaro console and press Connect — that is the whole setup."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <Input
              id="kasaro-key"
              type="password"
              spellCheck={false}
              placeholder="Paste your proxy key (rp1_…)"
              aria-label="Kasaro proxy key"
              disabled={!editable}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onBlur={() => void saveKasaro()}
              className="font-mono text-xs"
            />
            <Button
              size="default"
              onClick={() => void connect()}
              disabled={!editable || connecting || !(key.trim() || inUse)}
              title="Save this key, switch it on, then send one request through each session a job would get"
            >
              {connecting ? <Loader2 className="motion-safe:animate-spin" /> : <PlugZap />}
              {connecting ? "Connecting…" : result ? "Reconnect" : "Connect"}
            </Button>
            {inUse && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void saveKasaro({ enabled: false })}
                disabled={connecting}
                aria-label="Stop using the Kasaro key for jobs without their own proxies"
              >
                <PowerOff />
                Turn off
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Create a key on the console&apos;s <strong>API keys</strong> page; it is shown once.{" "}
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

          <Collapsible>
            <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-muted-foreground hover:text-foreground">
              <ChevronDown className="h-3.5 w-3.5 rotate-[-90deg] transition-transform group-data-[state=open]:rotate-0" />
              Target and session count
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <div className="grid grid-cols-[1fr_110px] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="kasaro-target" className="text-xs">
                    Target
                  </Label>
                  <Input
                    id="kasaro-target"
                    placeholder="US,GB · US-IL · region:EU"
                    disabled={!editable}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    onBlur={() => void saveKasaro()}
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
                    disabled={!editable}
                    value={sessions}
                    onChange={(e) => setSessions(Number(e.target.value))}
                    onBlur={() => void saveKasaro()}
                    className="text-xs"
                  />
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                A two-letter word is always a country, so write <code>region:EU</code> for a
                continent. Blank targets any exit Kasaro has. Each session holds one residential
                exit while it stays online, so a resumed job lands back on the same addresses.
              </p>
            </CollapsibleContent>
          </Collapsible>

          <p className="text-xs text-muted-foreground">
            Kasaro bills the traffic through these sessions, not the number of proxies, so every
            search a job makes spends the key&apos;s paid allowance. Remaining data shows in the
            console, and a job that runs it out stops with what the gateway said —{" "}
            <code>spend_limit_reached</code>.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Proxies you paste</CardTitle>
          <CardDescription className="text-xs">
            {status === "loading"
              ? "Loading…"
              : count === 0
                ? "Empty, so anything without its own list falls through to the key above, or scans from this connection."
                : `${count} default prox${count === 1 ? "y" : "ies"}, rotated in turn and health-checked before a run starts. These beat the key above.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="default-proxies" className="text-xs">
            Proxy list, one per line
          </Label>
          <Textarea
            id="default-proxies"
            rows={5}
            disabled={!editable}
            placeholder={"socks5://127.0.0.1:9050\nhttp://user:pass@proxy:8080"}
            value={pool}
            onChange={(e) => setPool(e.target.value)}
            onBlur={() => void savePool()}
            className="text-xs"
          />
          <p className="text-xs text-muted-foreground">
            Campaign chunks and scans an agent starts take this pool when they name none. New Scan
            opens with it as well, so clearing it there still runs that one job direct.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
