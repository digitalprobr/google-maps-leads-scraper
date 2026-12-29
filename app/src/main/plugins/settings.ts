/**
 * Plugin settings, persisted as JSON in ~/.gmaps-scraper/plugins.json.
 *
 * Exporter secrets (tokens, service-account keys) and the Kasaro proxy key are
 * encrypted with the OS keychain via Electron's safeStorage when the caller
 * provides a cipher, and never sent back to the renderer: it receives
 * SECRET_MASK instead, and saving SECRET_MASK keeps the stored value. The file
 * itself is 0600.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { clampSessions, type KasaroRoute } from "../scraper/kasaro";
import { clampConcurrency } from "../scraper/slot-queue";
import { EXPORTERS } from "./registry";
import type { ExporterConfig } from "./types";

export const SECRET_MASK = "••••••••";

export type SearchTransportSetting = "api" | "page" | "impit";

export interface ExporterSettings {
  config: ExporterConfig;
  /** Run this exporter automatically when a job completes. */
  autoOnComplete: boolean;
}

export interface McpSettings {
  /** Serve MCP over HTTP on 127.0.0.1 while the app is open. */
  enabled: boolean;
  port: number;
  /** Bearer token clients must send. */
  token: string;
  /** Allow agents to start, pause, resume and cancel scans (not just read). */
  allowControl: boolean;
}

export interface KasaroSettings {
  /** Give a job that named no proxies a pool built from a Kasaro key. */
  enabled: boolean;
  /**
   * The full `rp1_...` secret — the proxy password. Sealed with the keychain at
   * rest and only ever opened for a run or a check, never handed to the
   * renderer, which sees SECRET_MASK.
   */
  key: string;
  /** Where to land: "US", "US,GB", "US-IL" or "region:EU". Empty = anywhere. */
  target: string;
  /** Sticky sessions one job gets (1 to 8), each holding its own exit IP. */
  sessions: number;
}

export interface PluginSettings {
  /** Engine for Google identities (warm-up, place pages, the page transport). */
  googleBrowser: string;
  /** Engine for JavaScript-only business websites during enrichment. */
  enrichBrowser: string;
  /** HTTP client for website enrichment. */
  enrichHttp: string;
  /** Default search transport for new jobs. */
  searchTransport: SearchTransportSetting;
  /**
   * Proxies a job uses when it never named any of its own (campaign chunks,
   * agent-started scans). A scan whose proxy box was cleared runs direct — that
   * is a choice, not an absence, and it is stored as an empty list on the job.
   * When this list is empty as well, `kasaro` fills the pool instead.
   */
  defaultProxies: string[];
  /** A Kasaro key, so a pool needs pasting rather than buying one proxy at a time. */
  kasaro: KasaroSettings;
  exporters: Record<string, ExporterSettings>;
  mcp: McpSettings;
  /**
   * How many scans may run at the same time (1 to 8). The rest wait in line.
   * Each scan drives its own browser, so more at once means a heavier load
   * and an earlier push-back from Google.
   */
  maxConcurrentJobs: number;
}

export interface Cipher {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
}

export function newToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/** Beyond this many, a pasted list is a mistake rather than a rotation pool. */
const MAX_DEFAULT_PROXIES = 200;

/** Targets this long cannot reach the 255-byte username limit; the rest is noise. */
const MAX_KASARO_TARGET = 200;

/** Whatever a settings file holds, only usable proxy lines come out. */
function toProxies(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((p): p is string => typeof p === "string")
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, MAX_DEFAULT_PROXIES);
}

/**
 * A stored or submitted Kasaro block, made whole. The key keeps whatever form
 * it arrives in — sealed on disk, masked from the renderer — and the grammar is
 * checked where the route is actually built.
 */
function toKasaro(v: unknown, cur: KasaroSettings): KasaroSettings {
  const k = (v ?? {}) as Partial<KasaroSettings>;
  const key = typeof k.key === "string" ? k.key.trim() : cur.key;
  const target =
    typeof k.target === "string" ? k.target.trim().slice(0, MAX_KASARO_TARGET) : cur.target;
  return {
    enabled: typeof k.enabled === "boolean" ? k.enabled : cur.enabled,
    key: key === SECRET_MASK ? cur.key : key,
    target,
    sessions: k.sessions === undefined ? cur.sessions : clampSessions(k.sessions),
  };
}

export function defaultSettings(): PluginSettings {
  return {
    googleBrowser: "patchright-chrome",
    enrichBrowser: "patchright-chrome",
    enrichHttp: "node",
    searchTransport: "api",
    defaultProxies: [],
    kasaro: { enabled: false, key: "", target: "", sessions: 4 },
    exporters: {},
    mcp: { enabled: false, port: 7823, token: newToken(), allowControl: true },
    maxConcurrentJobs: 1,
  };
}

function secretKeys(exporterId: string): Set<string> {
  const e = EXPORTERS.find((x) => x.meta.id === exporterId);
  return new Set(e?.configFields.filter((f) => f.type === "secret").map((f) => f.key) ?? []);
}

const ENC = "enc:";

/**
 * Keeps settings in their stored form (exporter secrets sealed) and opens a
 * secret only when it is actually used — saving a new one or running an
 * export. The OS keychain can block on a permission prompt, so nothing on the
 * startup path (engine settings, MCP server) may touch it.
 *
 * The MCP bearer token is the exception: it is needed at launch to start the
 * server, so it lives in the owner-only (0600) settings file, like Jupyter's
 * token, rather than behind the keychain.
 */
export class PluginSettingsStore {
  private stored: PluginSettings | null = null;

  constructor(
    private readonly file: string,
    private readonly cipher: Cipher | null = null
  ) {}

  private seal(v: string): string {
    if (!this.cipher || !v) return v;
    try {
      return ENC + this.cipher.encrypt(v);
    } catch {
      return v; // no keychain available: the 0600 file is the protection
    }
  }

  private open(v: string): string {
    if (!v.startsWith(ENC)) return v;
    if (!this.cipher) return "";
    try {
      return this.cipher.decrypt(v.slice(ENC.length));
    } catch {
      return ""; // keychain changed: the user re-enters the secret
    }
  }

  /**
   * Seal a key the user just typed. An unchanged one (the mask came back, or
   * nothing about the key was patched) is already in its stored form.
   */
  private sealKey(k: KasaroSettings): KasaroSettings {
    return k.key && !k.key.startsWith(ENC) ? { ...k, key: this.seal(k.key) } : k;
  }

  private load(): PluginSettings {
    if (this.stored) return this.stored;
    const base = defaultSettings();
    let raw: Partial<PluginSettings> = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.file, "utf-8")) as Partial<PluginSettings>;
    } catch {
      /* first run or unreadable: defaults */
    }
    const s: PluginSettings = {
      ...base,
      ...raw,
      mcp: { ...base.mcp, ...raw.mcp },
      defaultProxies: toProxies(raw.defaultProxies),
      kasaro: toKasaro(raw.kasaro, base.kasaro),
      exporters: raw.exporters ?? {},
      maxConcurrentJobs: clampConcurrency(raw.maxConcurrentJobs),
    };
    const fresh = !raw.mcp?.token || raw.mcp.token.startsWith(ENC);
    if (fresh) s.mcp.token = newToken();
    this.stored = s;
    if (fresh) this.write(s); // persist the generated token
    return s;
  }

  private write(s: PluginSettings): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /**
   * Settings without opening any secret (exporter secrets stay sealed and must
   * not be used). Safe on the startup path: never touches the keychain.
   */
  getPublic(): PluginSettings {
    return structuredClone(this.load());
  }

  /** One exporter's config with its secrets opened, for running an export. */
  exporterConfig(id: string): ExporterConfig {
    const config = { ...(this.load().exporters[id]?.config ?? {}) };
    for (const k of secretKeys(id)) {
      const v = config[k];
      if (typeof v === "string") config[k] = this.open(v);
    }
    return config;
  }

  /** Everything with secrets opened (tests and tooling). */
  get(): PluginSettings {
    const s = this.getPublic();
    s.kasaro.key = this.open(s.kasaro.key);
    for (const id of Object.keys(s.exporters)) s.exporters[id]!.config = this.exporterConfig(id);
    return s;
  }

  /** Settings for the renderer: secrets replaced by SECRET_MASK (or ""). */
  getMasked(): PluginSettings {
    const s = this.getPublic();
    s.mcp.token = SECRET_MASK;
    if (s.kasaro.key) s.kasaro.key = SECRET_MASK;
    for (const [id, ex] of Object.entries(s.exporters))
      for (const k of secretKeys(id))
        if (typeof ex.config[k] === "string") ex.config[k] = ex.config[k] ? SECRET_MASK : "";
    return s;
  }

  /**
   * The pool source for a job that named no proxies: null when Kasaro is off,
   * otherwise the route with its key opened for this one run. Opening the
   * keychain here is allowed because a job starting is not the app starting.
   * An enabled route whose key reads empty is a key the keychain lost, and the
   * caller's error says to paste it again.
   */
  kasaroRoute(): KasaroRoute | null {
    const k = this.load().kasaro;
    if (!k.enabled) return null;
    return { key: k.key ? this.open(k.key) : "", target: k.target, sessions: k.sessions };
  }

  /** Merge a patch from the renderer; SECRET_MASK keeps the stored secret. */
  update(patch: Partial<PluginSettings>): PluginSettings {
    const cur = this.load();
    const next: PluginSettings = {
      ...cur,
      ...patch,
      mcp: { ...cur.mcp, ...patch.mcp, token: cur.mcp.token },
      exporters: { ...cur.exporters },
      defaultProxies: toProxies(patch.defaultProxies ?? cur.defaultProxies),
      kasaro: this.sealKey(toKasaro(patch.kasaro, cur.kasaro)),
      maxConcurrentJobs: clampConcurrency(patch.maxConcurrentJobs ?? cur.maxConcurrentJobs),
    };
    for (const [id, ex] of Object.entries(patch.exporters ?? {})) {
      const prev = cur.exporters[id]?.config ?? {};
      const config: ExporterConfig = { ...ex.config };
      for (const k of secretKeys(id)) {
        const v = config[k];
        if (v === SECRET_MASK) config[k] = prev[k];
        else if (typeof v === "string") config[k] = this.seal(v);
      }
      next.exporters[id] = { autoOnComplete: !!ex.autoOnComplete, config };
    }
    this.stored = next;
    this.write(next);
    return this.getMasked();
  }

  regenerateMcpToken(): string {
    const s = this.load();
    s.mcp.token = newToken();
    this.write(s);
    return s.mcp.token;
  }
}
