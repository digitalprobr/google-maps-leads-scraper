/**
 * What a transfer file may contain, and how the settings file is made safe to
 * put inside one.
 *
 * Secrets sealed by the OS keychain (`enc:` values) are worthless on another
 * machine and are dropped rather than carried and silently unreadable. Proxy
 * lists are *not* dropped: a saved pool is plain credentials that the jobs
 * themselves already store, so removing it here would only break the resume.
 *
 * Pure functions over JSON text so the rules are testable without Electron.
 */

/** Databases the app keeps in its data folder, and the settings file. */
export const BUNDLE_FILES = ["jobs.db", "scan.db", "reviews.db", "telemetry.db", "plugins.json"];

const DB_NAMES = new Set(BUNDLE_FILES);
/** Per-job working files, named by their job id. */
const DATA_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(csv|tiles\.jsonl)$/i;
/** Cookie jars, named by a hash of the exit they belong to. */
const IDENTITY_FILE = /^identity-[0-9a-f]{16}\.json$/i;

/** A name from an untrusted transfer file that we are willing to write anywhere. */
export function isExpectedBundlePath(name: string, opts: { identities: boolean }): boolean {
  if (DB_NAMES.has(name)) return true;
  const [top, leaf] = name.split("/");
  if (!top || !leaf || name.split("/").length !== 2) return false;
  if (top === "data") return DATA_FILE.test(leaf);
  if (top === "identities") return opts.identities && IDENTITY_FILE.test(leaf);
  return false;
}

/** Which sealed or named secret fields an exporter config can hold. */
export type SecretFieldsFor = (exporterId: string) => string[];

export interface StrippedSettings {
  /** Same shape as plugins.json, with every secret emptied. */
  json: string;
  /** Human-readable labels of what stayed behind, for the transfer summary. */
  removed: string[];
}

const ENCRYPTED = "enc:";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Take the settings file as stored and empty anything the other machine could
 * not read (or should not be given). Anything holding a keychain-sealed value is
 * dropped even when this version does not know the field, so a secret added by a
 * later build cannot leak out of the keychain by accident.
 */
export function stripBundleSecrets(
  rawJson: string,
  secretFieldsFor: SecretFieldsFor
): StrippedSettings {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) throw new Error("the settings file is not an object");
  const removed = new Set<string>();
  const drop = (label: string, holder: Record<string, unknown>, key: string): void => {
    if (holder[key] === "" || holder[key] === undefined) return;
    holder[key] = "";
    removed.add(label);
  };

  if (isRecord(parsed.kasaro)) drop("Kasaro proxy key", parsed.kasaro, "key");
  if (isRecord(parsed.mcp)) drop("MCP bearer token", parsed.mcp, "token");
  if (isRecord(parsed.exporters)) {
    for (const [id, entry] of Object.entries(parsed.exporters)) {
      if (!isRecord(entry) || !isRecord(entry.config)) continue;
      for (const field of secretFieldsFor(id)) drop(`${id} · ${field}`, entry.config, field);
    }
  }
  sweepSealed(parsed, "this machine", (label) => removed.add(label));

  return { json: JSON.stringify(parsed, null, 2), removed: [...removed] };
}

/**
 * Any leftover keychain-sealed string, wherever it sits. A sealed value is
 * unreadable off this machine, so carrying it would only invite a silent
 * "your key vanished" on the other side.
 */
function sweepSealed(node: unknown, trail: string, note: (label: string) => void): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => sweepSealed(item, `${trail}[${i}]`, note));
    return;
  }
  if (!isRecord(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string") {
      if (value.startsWith(ENCRYPTED)) {
        node[key] = "";
        note(`${trail}.${key}`);
      }
      continue;
    }
    sweepSealed(value, `${trail}.${key}`, note);
  }
}

/** True when a value that came out of a transfer file may be a secret. */
export function looksSealed(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(ENCRYPTED);
}
