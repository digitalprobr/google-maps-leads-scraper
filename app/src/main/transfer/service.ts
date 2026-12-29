/**
 * Moving this machine's work to another one, and picking it up there.
 *
 * Export snapshots the four databases with SQLite's online backup (so a scan can
 * keep running and the copy is still consistent), drops the keychain-sealed
 * secrets, and writes one file. Import verifies it, then merges — never
 * overwrites — what is already here, and leaves every unfinished job waiting for
 * a deliberate Resume rather than starting traffic from a new IP by itself.
 *
 * Electron-free: the save/open dialogs happen in ipc.ts, which hands this the
 * paths. Everything here runs against a data directory.
 */
import fs from "fs";
import os from "os";
import path from "path";
import {
  assertReadable,
  bundleFileName,
  extractBundle,
  readBundleManifest,
  writeBundle,
  type BundleSourceEntry,
} from "./bundle";
import {
  backupDatabaseInto,
  isSqliteDatabase,
  mergeDatabaseInto,
  withDatabase,
  type TableMerge,
} from "./sqlite";
import { isExpectedBundlePath, stripBundleSecrets, type SecretFieldsFor } from "./settings";
import type { PluginSettings } from "../plugins/settings";
import type { ExporterConfig } from "../plugins/types";

/** The databases, in the order their size grows. */
const DATABASES = ["jobs.db", "scan.db", "reviews.db", "telemetry.db"];
/** Statuses that mean a scan stopped with work left, so Resume is offered. */
const RESUMABLE = new Set(["interrupted", "paused", "failed"]);

export interface SettingsPort {
  /** Stored form: secrets still sealed, so nothing here touches the keychain. */
  getPublic(): PluginSettings;
  /** A renderer-shaped patch; SECRET_MASK in a secret field keeps the stored one. */
  update(patch: Partial<PluginSettings>): PluginSettings;
  /** The value that means "leave this secret alone" when saving settings. */
  secretMask: string;
  secretFieldsFor: SecretFieldsFor;
}

export interface TransferProgress {
  phase: "export" | "import";
  step: string;
  done: number;
  total: number;
}

export interface ExportOptions {
  /** Per-job CSV and tile logs. On by default: they are the results the user made. */
  includeResults?: boolean;
  /** Warm browser cookie jars. Off by default — they are as good as a session. */
  includeIdentities?: boolean;
}

export interface TransferCounts {
  jobs: number;
  /** Jobs the other machine can resume straight away. */
  resumable: number;
  leads: number;
  tilesDone: number;
  tilesTotal: number;
}

export interface ExportSummary {
  file: string;
  bytes: number;
  counts: TransferCounts;
  /** Every name that went into the file, with its size before compression. */
  included: Array<{ name: string; size: number }>;
  /** Secrets that deliberately did not travel. */
  secretsLeftBehind: string[];
  notes: string[];
}

export interface ImportSummary {
  file: string;
  /** The app version that wrote the file, and when. */
  createdWith: string;
  createdAt: string;
  counts: TransferCounts;
  /** Per table, per database. */
  tables: Array<{ db: string } & TableMerge>;
  newJobs: number;
  /** Jobs already on this machine, whose local progress was kept. */
  existingJobs: number;
  resumeReady: number;
  filesWritten: number;
  filesSkipped: number;
  identitiesWritten: number;
  /** Paths in the file this version refused to write. */
  unrecognised: string[];
  settingsRestored: boolean;
  notes: string[];
}

export interface TransferPorts {
  dataDir: string;
  appVersion: string;
  settings: SettingsPort;
  /** How many scans are running right now, for the "not an exact copy" warning. */
  runningJobs: () => number;
  onProgress?: (p: TransferProgress) => void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function listFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile());
  } catch {
    return [];
  }
}

export class TransferService {
  constructor(private readonly ports: TransferPorts) {}

  /** A suggested name for the save dialog. */
  get suggestedFileName(): string {
    return bundleFileName(this.ports.appVersion);
  }

  /** Live totals, read straight from the databases so no cache can disagree. */
  counts(): TransferCounts {
    const empty: TransferCounts = {
      jobs: 0,
      resumable: 0,
      leads: 0,
      tilesDone: 0,
      tilesTotal: 0,
    };
    try {
      const jobsFile = path.join(this.ports.dataDir, "jobs.db");
      const scanFile = path.join(this.ports.dataDir, "scan.db");
      if (!fs.existsSync(jobsFile)) return empty;
      const jobs = withDatabase(jobsFile, (db) => {
        const rows = db.prepare("SELECT status FROM jobs").all() as Array<{ status: string }>;
        return {
          jobs: rows.length,
          resumable: rows.filter((r) => RESUMABLE.has(r.status)).length,
        };
      });
      const scan = fs.existsSync(scanFile)
        ? withDatabase(scanFile, (db) => {
            const places = (db.prepare("SELECT COUNT(*) AS n FROM places").get() as { n: number })
              .n;
            const tiles = db
              .prepare(
                "SELECT COUNT(*) AS total, SUM(CASE WHEN status IN ('ok','empty') THEN 1 ELSE 0 END) AS done FROM tiles"
              )
              .get() as { total: number; done: number | null };
            return { leads: places, tilesDone: tiles.done ?? 0, tilesTotal: tiles.total };
          })
        : { leads: 0, tilesDone: 0, tilesTotal: 0 };
      return { ...empty, ...jobs, ...scan };
    } catch {
      return empty;
    }
  }

  async exportTo(destFile: string, opts: ExportOptions = {}): Promise<ExportSummary> {
    const { dataDir } = this.ports;
    const includeResults = opts.includeResults !== false;
    const includeIdentities = opts.includeIdentities === true;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gmaps-transfer-"));
    const step = (done: number, total: number, s: string) =>
      this.ports.onProgress?.({ phase: "export", step: s, done, total });

    try {
      const entries: BundleSourceEntry[] = [];
      const planned = DATABASES.length + 1 + (includeResults ? 1 : 0) + (includeIdentities ? 1 : 0);
      let done = 0;

      for (const name of DATABASES) {
        const live = path.join(dataDir, name);
        step(++done, planned, name);
        if (!fs.existsSync(live)) continue;
        const out = path.join(tmp, name);
        await backupDatabaseInto(live, out);
        entries.push({ name, file: out });
      }

      step(++done, planned, "settings");
      const pluginsFile = path.join(dataDir, "plugins.json");
      let secretsLeftBehind: string[] = [];
      if (fs.existsSync(pluginsFile)) {
        const stripped = stripBundleSecrets(
          fs.readFileSync(pluginsFile, "utf-8"),
          this.ports.settings.secretFieldsFor
        );
        secretsLeftBehind = stripped.removed;
        const out = path.join(tmp, "plugins.json");
        fs.writeFileSync(out, stripped.json, { encoding: "utf-8", mode: 0o600 });
        entries.push({ name: "plugins.json", file: out });
      }

      if (includeResults) {
        step(++done, planned, "results");
        const dataFolder = path.join(dataDir, "data");
        for (const f of listFiles(dataFolder)) {
          const name = `data/${f}`;
          if (!isExpectedBundlePath(name, { identities: false })) continue;
          entries.push({ name, file: path.join(dataFolder, f) });
        }
      }
      if (includeIdentities) {
        step(++done, planned, "browser identities");
        const dir = path.join(dataDir, "identities");
        for (const f of listFiles(dir)) {
          const name = `identities/${f}`;
          if (!isExpectedBundlePath(name, { identities: true })) continue;
          entries.push({ name, file: path.join(dir, f) });
        }
      }

      const counts = this.counts();
      const notes: string[] = [];
      if (this.ports.runningJobs() > 0) {
        notes.push(
          `${this.ports.runningJobs()} scans are still running, so their newest leads are not in this file. Pause them and export again for an exact copy.`
        );
      }
      if (secretsLeftBehind.length) {
        notes.push(
          `Kept on this machine because the keychain cannot travel: ${secretsLeftBehind.join(", ")}.`
        );
      } else {
        notes.push("No saved secrets to leave behind — none were set.");
      }
      notes.push(
        "Saved proxy pools and each job's own proxy list do travel with the file, credentials and all. Treat it like a password."
      );
      notes.push(
        includeIdentities
          ? "Browser identities are inside, so the other machine reuses your warm Google sessions. Anyone holding this file can too."
          : "Browser identities are not inside: the other machine warms up again on its first scans."
      );

      const manifest = await writeBundle(destFile, {
        entries,
        createdWith: this.ports.appVersion,
        notes,
        onEntry: (i, total, name) => step(i, total, name),
      });
      const bytes = fs.statSync(destFile).size;
      return {
        file: destFile,
        bytes,
        counts,
        included: manifest.entries.map((e) => ({ name: e.name, size: e.size })),
        secretsLeftBehind,
        notes,
      };
    } catch (err) {
      fs.rmSync(destFile, { force: true });
      throw err;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async importFrom(srcFile: string): Promise<ImportSummary> {
    const { dataDir } = this.ports;
    const manifest = readBundleManifest(srcFile);
    assertReadable(manifest);
    if (!manifest.entries.some((e) => e.name === "jobs.db")) {
      throw new Error("this transfer file holds no jobs database, so there is nothing to restore");
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gmaps-import-"));
    const step = (done: number, total: number, s: string) =>
      this.ports.onProgress?.({ phase: "import", step: s, done, total });

    try {
      const { written, skipped } = await extractBundle(srcFile, tmp, {
        manifest,
        allow: (name) => isExpectedBundlePath(name, { identities: true }),
        onEntry: (i, total, name) => step(i, total, name),
      });
      const have = new Set(written.map((w) => w.name));
      const unrecognised = skipped.filter((n) => !have.has(n));

      const jobsFile = path.join(dataDir, "jobs.db");
      const idsBefore = fs.existsSync(jobsFile)
        ? new Set(
            withDatabase(jobsFile, (db) =>
              (db.prepare("SELECT id FROM jobs").all() as Array<{ id: string }>).map((r) => r.id)
            )
          )
        : new Set<string>();

      const tables: ImportSummary["tables"] = [];
      for (const name of DATABASES) {
        if (!have.has(name)) continue;
        step(0, 1, `merging ${name}`);
        const source = path.join(tmp, name);
        if (!isSqliteDatabase(source)) {
          throw new Error(`"${name}" inside the transfer file is not a database`);
        }
        const target = path.join(dataDir, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (!fs.existsSync(target)) {
          // Nothing to merge into: this machine has never run that store.
          fs.copyFileSync(source, target);
          fs.chmodSync(target, 0o600);
          tables.push({
            db: name,
            table: "(whole file)",
            sourceRows: 0,
            copied: 0,
            skipped: 0,
            note: "installed as-is — this machine had no such file",
          });
          continue;
        }
        for (const t of mergeDatabaseInto(source, target)) tables.push({ db: name, ...t });
      }

      const restored = this.settleImportedJobs(jobsFile, path.join(tmp, "jobs.db"), idsBefore);

      let settingsRestored = false;
      let wantsKasaro = false;
      if (have.has("plugins.json")) {
        const merged = this.mergeSettings(path.join(tmp, "plugins.json"));
        settingsRestored = merged.restored;
        wantsKasaro = merged.kasaroEnabled;
      }

      let filesWritten = 0;
      let filesSkipped = 0;
      let identitiesWritten = 0;
      for (const w of written) {
        if (!w.name.startsWith("data/") && !w.name.startsWith("identities/")) continue;
        const dest = path.join(dataDir, ...w.name.split("/"));
        if (fs.existsSync(dest)) {
          filesSkipped++;
          continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(w.file, dest);
        fs.chmodSync(dest, 0o600);
        if (w.name.startsWith("identities/")) identitiesWritten++;
        else filesWritten++;
      }

      const counts = this.counts();
      const notes: string[] = manifest.notes.map((n) => `From the other machine: ${n}`);
      notes.push(
        wantsKasaro
          ? "Settings → Proxies arrives switched on for provider exits, but the key itself cannot leave a keychain: paste it here before resuming, or the scan stops with a missing-key error."
          : "Secrets do not travel between machines. Paste your Kasaro key in Settings → Proxies, and any exporter tokens, before resuming a scan that needs them."
      );
      if (restored.existing > 0) {
        notes.push(
          `${restored.existing} jobs were already on this machine, so their progress here was kept instead of the file's. Delete the local job and restore again to take the file's version.`
        );
      }
      if (identitiesWritten > 0) {
        notes.push(`${identitiesWritten} browser identities were restored.`);
      }
      if (unrecognised.length > 0) {
        notes.push(
          `${unrecognised.length} files in the transfer were left out — this app version does not know them.${unrecognised.slice(0, 3).join(", ")}`
        );
      }

      return {
        file: srcFile,
        createdWith: manifest.createdWith,
        createdAt: manifest.createdAt,
        counts,
        tables,
        newJobs: restored.added.length,
        existingJobs: restored.existing,
        resumeReady: counts.resumable,
        filesWritten,
        filesSkipped,
        identitiesWritten,
        unrecognised,
        settingsRestored,
        notes,
      };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /**
   * Imported scans wait for a click. A job the old machine left "running" never
   * ran to the end here, so it becomes interrupted (the status Resume offers),
   * and its auto-resume time is dropped: nothing should start scraping from a
   * new IP on its own because a file was opened.
   */
  private settleImportedJobs(
    jobsFile: string,
    bundledJobsFile: string,
    idsBefore: Set<string>
  ): { added: string[]; existing: number } {
    if (!fs.existsSync(jobsFile) || !fs.existsSync(bundledJobsFile)) {
      return { added: [], existing: 0 };
    }
    const bundleIds = withDatabase(
      bundledJobsFile,
      (db) =>
        new Set((db.prepare("SELECT id FROM jobs").all() as Array<{ id: string }>).map((r) => r.id))
    );
    const added: string[] = [];
    const existing = withDatabase(jobsFile, (db) => {
      const get = db.prepare("SELECT id, status, data FROM jobs WHERE id = ?");
      const setStatus = db.prepare("UPDATE jobs SET status = ? WHERE id = ?");
      const setData = db.prepare("UPDATE jobs SET data = ? WHERE id = ?");
      let already = 0;
      for (const id of bundleIds) {
        const row = get.get(id) as { id: string; status: string; data: string } | undefined;
        if (!row) continue; // deleted since the merge; nothing to settle
        if (idsBefore.has(id)) {
          already++;
          continue;
        }
        added.push(id);
        // paused / interrupted / failed / completed carry over as they were.
        if (["pending", "queued", "running"].includes(row.status)) {
          setStatus.run("interrupted", id);
        }
        const data = safeJson(row.data);
        if (isRecord(data) && data.resume_at) {
          data.resume_at = null;
          setData.run(JSON.stringify(data), id);
        }
      }
      return already;
    });
    return { added, existing };
  }

  /**
   * Carry the settings over while leaving this machine's secrets alone. The
   * bundle's secret fields are empty, so each one is answered with the mask that
   * tells the store to keep what it already has.
   */
  private mergeSettings(bundledPluginsFile: string): { restored: boolean; kasaroEnabled: boolean } {
    const none = { restored: false, kasaroEnabled: false };
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(bundledPluginsFile, "utf-8"));
    } catch {
      return none;
    }
    if (!isRecord(raw)) return none;
    const mask = this.ports.settings.secretMask;
    const patch: Partial<PluginSettings> = {};

    for (const key of ["googleBrowser", "enrichBrowser", "enrichHttp"] as const) {
      if (typeof raw[key] === "string") patch[key] = raw[key];
    }
    const transport = raw.searchTransport;
    if (transport === "api" || transport === "page" || transport === "impit") {
      patch.searchTransport = transport;
    }
    if (Array.isArray(raw.defaultProxies)) {
      patch.defaultProxies = raw.defaultProxies.filter((p): p is string => typeof p === "string");
    }
    if (typeof raw.maxConcurrentJobs === "number") {
      patch.maxConcurrentJobs = raw.maxConcurrentJobs;
    }
    if (isRecord(raw.kasaro)) {
      const k = raw.kasaro;
      patch.kasaro = {
        enabled: typeof k.enabled === "boolean" ? k.enabled : false,
        // The mask, not the empty string the bundle carries, keeps this keychain's key.
        key: mask,
        target: typeof k.target === "string" ? k.target : "",
        sessions: typeof k.sessions === "number" ? k.sessions : 4,
      };
    }
    if (isRecord(raw.mcp)) {
      const m = raw.mcp;
      patch.mcp = {
        enabled: typeof m.enabled === "boolean" ? m.enabled : false,
        port: typeof m.port === "number" ? m.port : 7823,
        // Never the bundle's: update() keeps this machine's own token.
        token: mask,
        allowControl: typeof m.allowControl === "boolean" ? m.allowControl : false,
      };
    }
    if (isRecord(raw.exporters)) {
      const exporters: PluginSettings["exporters"] = {};
      for (const [id, entry] of Object.entries(raw.exporters)) {
        if (!isRecord(entry)) continue;
        // Only scalars survive: that is all an exporter config can hold, and the
        // file came from another machine.
        const config: ExporterConfig = {};
        if (isRecord(entry.config)) {
          for (const [field, value] of Object.entries(entry.config)) {
            if (
              typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"
            ) {
              config[field] = value;
            }
          }
        }
        for (const field of this.ports.settings.secretFieldsFor(id)) {
          if (config[field] !== undefined) config[field] = mask;
        }
        exporters[id] = {
          autoOnComplete: entry.autoOnComplete === true,
          config,
        };
      }
      patch.exporters = exporters;
    }

    this.ports.settings.update(patch);
    return { restored: true, kasaroEnabled: patch.kasaro?.enabled === true };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
