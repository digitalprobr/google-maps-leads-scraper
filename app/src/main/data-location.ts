/**
 * Which folder the app keeps its databases in.
 *
 * `~/.gmaps-scraper` is the answer unless the user points the app somewhere else
 * from Settings — a folder on an external disk or a shared volume — or sets
 * `GMAPS_DATA_DIR`. The choice is recorded in `location.json`, which always
 * stays in the default folder: the pointer must not live inside the data it
 * points at, and both the desktop app and the plain-node MCP CLI read this one
 * file.
 *
 * A chosen folder that cannot be used (an unmounted disk, a removed USB stick)
 * never stops the app from starting. It falls back to the default folder and
 * says why, so the screen can show that the work on the drive is not lost, only
 * unreachable.
 *
 * Electron-free on purpose: this runs at module load in the main process, and
 * importing electron from the CLI would break it.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { isSqliteDatabase, withDatabase } from "./transfer/sqlite";

/** The file that records the choice, and its shape. */
const LOCATION_FILE = "location.json";
const LOCATION_VERSION = 1;

/** The four databases, in the order the app opens them. */
const DATABASES = ["jobs.db", "scan.db", "reviews.db", "telemetry.db"];

/** Statuses that mean a scan stopped with work left, so Resume is offered. */
const WAITING = ["interrupted", "paused", "failed"];

export type LocationSource = "env" | "chosen" | "default";

export interface DataLocation {
  /** Where the app will read and write. Always a usable folder. */
  dir: string;
  /** Which rule decided. */
  source: LocationSource;
  /** Why a pointed-at folder was passed over; null when nothing was overridden. */
  note: string | null;
}

export interface FolderCheck {
  ok: boolean;
  /** What to tell the user when `ok` is false. */
  reason: string;
  /** True when the folder is the built-in one, so the choice can just be cleared. */
  isDefault: boolean;
}

export interface DataDirPeek {
  exists: boolean;
  writable: boolean;
  /** Whether any of the four databases are here. */
  databases: string[];
  jobs: number;
  /** Jobs waiting on a Resume click. */
  waiting: number;
  leads: number;
  /** Combined size of the databases, so an empty folder reads as empty. */
  bytes: number;
  /** When a database could not be read: this is what the switch dialog says. */
  error: string | null;
}

export function defaultDataDir(home: string = os.homedir()): string {
  return path.join(home, ".gmaps-scraper");
}

/** The pointer file, which lives in the default folder and nowhere else. */
export function locationFile(defaultDir: string = defaultDataDir()): string {
  return path.join(defaultDir, LOCATION_FILE);
}

/** The recorded choice, or null when there is none. A broken file reads as none. */
export function readChosenDir(pointer: string = locationFile()): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(pointer, "utf-8"));
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const dir = (raw as Record<string, unknown>).dir;
  return typeof dir === "string" && dir.trim() !== "" ? dir : null;
}

/**
 * Record a folder, or clear the choice with null. The default folder is created
 * if needed, because it is the only place the app is allowed to make.
 */
export function writeChosenDir(dir: string | null, pointer: string = locationFile()): void {
  fs.mkdirSync(path.dirname(pointer), { recursive: true });
  if (dir === null) {
    fs.rmSync(pointer, { force: true });
    return;
  }
  const body = `${JSON.stringify({ version: LOCATION_VERSION, dir: path.resolve(dir) }, null, 2)}\n`;
  fs.writeFileSync(pointer, body, "utf-8");
}

/**
 * Is this a folder the app may keep its databases in? The checks are about
 * protecting the user from an unlucky choice: the home folder itself, the top of
 * a drive, a path that belongs to the app and is replaced on update, or a folder
 * the app cannot actually write to.
 */
export function checkFolder(
  dir: string,
  opts: { home?: string; forbidden?: string[] } = {}
): FolderCheck {
  const home = opts.home ?? os.homedir();
  if (typeof dir !== "string" || dir.trim() === "") {
    return { ok: false, reason: "no folder was chosen", isDefault: false };
  }
  if (!path.isAbsolute(dir)) {
    return { ok: false, reason: `"${dir}" is not a full path`, isDefault: false };
  }
  const resolved = path.resolve(dir);
  const defaultDir = defaultDataDir(home);
  if (resolved === defaultDir) return { ok: true, reason: "", isDefault: true };

  if (resolved === path.resolve(home)) {
    return {
      ok: false,
      reason:
        "that is your home folder itself. Choose a folder inside it, so the app does not drop its files next to your Documents.",
      isDefault: false,
    };
  }
  if (resolved === path.parse(resolved).root) {
    return {
      ok: false,
      reason: "the top of a drive is not a data folder. Choose a folder on it.",
      isDefault: false,
    };
  }
  for (const root of opts.forbidden ?? []) {
    if (!root) continue;
    const base = path.resolve(root);
    if (resolved === base || resolved.startsWith(base + path.sep)) {
      return {
        ok: false,
        reason: "that folder belongs to the app itself and is replaced when the app updates.",
        isDefault: false,
      };
    }
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return {
      ok: false,
      reason: `there is no folder at ${resolved} — an unmounted disk, or a path typed by hand?`,
      isDefault: false,
    };
  }
  if (!stat.isDirectory()) {
    return { ok: false, reason: `${resolved} is not a folder`, isDefault: false };
  }
  try {
    fs.accessSync(resolved, fs.constants.W_OK);
  } catch {
    return { ok: false, reason: `${resolved} cannot be written to`, isDefault: false };
  }
  return { ok: true, reason: "", isDefault: false };
}

/**
 * Decide where to work. Never throws: an unusable pointer falls back to the
 * default folder with a note that says what happened.
 */
export function resolveDataLocation(
  opts: { home?: string; env?: string; pointer?: string; forbidden?: string[] } = {}
): DataLocation {
  const home = opts.home ?? os.homedir();
  const fallback = defaultDataDir(home);
  const fromEnv = opts.env ?? process.env.GMAPS_DATA_DIR;
  if (fromEnv && fromEnv.trim() !== "") {
    return { dir: path.resolve(fromEnv.trim()), source: "env", note: null };
  }
  const chosen = readChosenDir(opts.pointer ?? locationFile(fallback));
  if (!chosen) return { dir: fallback, source: "default", note: null };
  const resolved = path.resolve(chosen);
  if (resolved === fallback) return { dir: fallback, source: "default", note: null };
  const check = checkFolder(resolved, { home, forbidden: opts.forbidden ?? [] });
  if (!check.ok) {
    return {
      dir: fallback,
      source: "default",
      note:
        `This app was pointed at ${resolved}, which it cannot use (${check.reason}). ` +
        `Working in ${fallback} until you point it somewhere else. Nothing was deleted.`,
    };
  }
  return { dir: resolved, source: "chosen", note: null };
}

/**
 * What is already inside a folder, so the user can see what switching to it
 * would show them. Read-only: a folder is not touched by looking at it, and a
 * file that is not a SQLite database is reported rather than opened.
 */
export function peekDataDir(dir: string): DataDirPeek {
  const empty: DataDirPeek = {
    exists: false,
    writable: false,
    databases: [],
    jobs: 0,
    waiting: 0,
    leads: 0,
    bytes: 0,
    error: null,
  };
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    return empty;
  }
  if (!stat.isDirectory()) return empty;
  let writable = true;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  const present = DATABASES.filter((f) => fs.existsSync(path.join(dir, f)));
  const out: DataDirPeek = { ...empty, exists: true, writable, databases: present };
  for (const f of present) {
    try {
      out.bytes += fs.statSync(path.join(dir, f)).size;
    } catch {
      // A size that cannot be read only costs the summary line.
    }
  }
  if (present.length === 0) return out;

  const jobsFile = path.join(dir, "jobs.db");
  const scanFile = path.join(dir, "scan.db");
  try {
    if (fs.existsSync(jobsFile) && isSqliteDatabase(jobsFile)) {
      out.jobs = countRows(jobsFile, "jobs");
      out.waiting = countWhere(jobsFile, "jobs", "status", WAITING);
    }
    if (fs.existsSync(scanFile) && isSqliteDatabase(scanFile)) {
      out.leads = countRows(scanFile, "places");
    }
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  return out;
}

function countRows(file: string, table: string): number {
  return countWhere(file, table, null, []);
}

/** Rows in a table, or only those whose column holds one of `values`. */
function countWhere(file: string, table: string, column: string | null, values: string[]): number {
  if (!isSqliteDatabase(file)) return 0;
  return withDatabase(file, (db) => {
    const has = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!has) return 0;
    if (!column)
      return (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
    const placeholders = values.map(() => "?").join(", ");
    return (
      db
        .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" IN (${placeholders})`)
        .get(...values) as { n: number }
    ).n;
  });
}
