/**
 * The transfer bundle: one file that carries everything needed to continue
 * scans on a second machine.
 *
 * Layout:
 *   [entry 0 gz][entry 1 gz]...[manifest JSON][u32 manifest length]["GMAPSBND"]
 *
 * The manifest sits at the end so writing never seeks back, and each entry
 * records its own offset, compressed length and sha256, so a file damaged in
 * transit fails on the entry that broke instead of at the first SQLite read.
 *
 * Node built-ins only — no Electron — so the format itself is testable.
 */
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { Transform, Writable } from "stream";
import { pipeline } from "stream/promises";
import { createGunzip, createGzip } from "zlib";

const MAGIC = "GMAPSBND";
/** Bump when the layout or the set of carried files changes in a breaking way. */
export const BUNDLE_FORMAT_VERSION = 1;

/** File extension a bundle is saved under (filter label lives in the dialog). */
export const BUNDLE_EXTENSION = "gmt";

const TRAILER_BYTES = 4 + MAGIC.length;
/** A bigger index means a hostile or broken file, not a real transfer. */
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 100_000;

export interface BundleEntryMeta {
  /** Forward-slash relative name inside the bundle, e.g. "data/<id>.csv". */
  name: string;
  /** Byte offset of the compressed bytes. */
  offset: number;
  /** Compressed length, which is what the offset arithmetic walks over. */
  gzSize: number;
  /** Original size, for the summary the user reads. */
  size: number;
  /** Lowercase hex sha256 of the *compressed* bytes. */
  sha256: string;
}

export interface BundleSourceEntry {
  name: string;
  /** Absolute path of the file to read. */
  file: string;
}

export interface BundleManifest {
  formatVersion: number;
  app: "gmaps-scraper";
  createdAt: string;
  /** app.getVersion() of the machine that wrote the file. */
  createdWith: string;
  notes: string[];
  entries: BundleEntryMeta[];
}

/** A name may only be plain path segments; nothing absolute, nothing hidden. */
const SAFE_NAME = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

function assertSafeName(name: string): void {
  if (!SAFE_NAME.test(name) || name.split("/").includes("..")) {
    throw new Error(`Transfer file asks for an unsafe path: "${name}"`);
  }
}

/** Write `buf` at `pos`, surviving short writes; returns bytes written. */
function writeAt(fd: number, buf: Buffer, pos: number): number {
  let off = 0;
  while (off < buf.length) {
    const n = fs.writeSync(fd, buf, off, buf.length - off, pos + off);
    if (n <= 0) throw new Error(`bundle write stalled after ${off} of ${buf.length} bytes`);
    off += n;
  }
  return off;
}

function readAt(fd: number, buf: Buffer, pos: number): number {
  let off = 0;
  while (off < buf.length) {
    const n = fs.readSync(fd, buf, off, buf.length - off, pos + off);
    if (n <= 0) break;
    off += n;
  }
  if (off !== buf.length) throw new Error("unexpected end of transfer file");
  return off;
}

/** A default save-dialog name: gmaps-transfer-2026-12-30-2.7.0.gmt */
export function bundleFileName(version: string, at: Date = new Date()): string {
  const day = at.toISOString().slice(0, 10);
  const safe = version.replace(/[^0-9A-Za-z.]/g, "-");
  return `gmaps-transfer-${day}-${safe}.${BUNDLE_EXTENSION}`;
}

export async function writeBundle(
  dest: string,
  opts: {
    entries: BundleSourceEntry[];
    createdWith: string;
    notes?: string[];
    onEntry?: (done: number, total: number, name: string) => void;
  }
): Promise<BundleManifest> {
  if (opts.entries.length > MAX_ENTRIES) {
    throw new Error(`too many files for one transfer (${opts.entries.length})`);
  }
  const seen = new Set<string>();
  for (const e of opts.entries) {
    assertSafeName(e.name);
    if (seen.has(e.name)) throw new Error(`file listed twice in the transfer: ${e.name}`);
    seen.add(e.name);
  }

  // Owner-only: the bundle carries proxy credentials and, when asked, cookies.
  const fd = fs.openSync(dest, "wx", 0o600);
  const entries: BundleEntryMeta[] = [];
  let pos = 0;
  try {
    let done = 0;
    for (const e of opts.entries) {
      const start = pos;
      const hash = createHash("sha256");
      const sink = new Writable({
        write(chunk: Buffer, _enc, cb) {
          try {
            hash.update(chunk);
            pos += writeAt(fd, chunk, pos);
            cb();
          } catch (err) {
            cb(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
      await pipeline(fs.createReadStream(e.file), createGzip(), sink);
      entries.push({
        name: e.name,
        offset: start,
        gzSize: pos - start,
        size: fs.statSync(e.file).size,
        sha256: hash.digest("hex"),
      });
      opts.onEntry?.(++done, opts.entries.length, e.name);
    }

    const manifest: BundleManifest = {
      formatVersion: BUNDLE_FORMAT_VERSION,
      app: "gmaps-scraper",
      createdAt: new Date().toISOString(),
      createdWith: opts.createdWith,
      notes: opts.notes ?? [],
      entries,
    };
    const json = Buffer.from(JSON.stringify(manifest), "utf-8");
    pos += writeAt(fd, json, pos);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(json.length, 0);
    pos += writeAt(fd, len, pos);
    pos += writeAt(fd, Buffer.from(MAGIC, "latin1"), pos);
    return manifest;
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(dest, { force: true });
    throw err;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed on the error path */
    }
  }
}

function asString(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Error(`${what} is not text`);
  return v;
}

function asNumber(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new Error(`${what} is not a byte count`);
  }
  return v;
}

/** Shape checks, so a hand-edited index cannot reach the extractor uninvited. */
function parseManifest(json: Buffer): BundleManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(json.toString("utf-8"));
  } catch {
    throw new Error("the transfer file's index is not readable — the file is damaged");
  }
  if (typeof raw !== "object" || raw === null) throw new Error("transfer index is not an object");
  const o = raw as Record<string, unknown>;
  if (o.app !== "gmaps-scraper") throw new Error("this file was not made by the leads scraper");
  if (!Array.isArray(o.entries) || o.entries.length > MAX_ENTRIES) {
    throw new Error("transfer index lists an impossible number of files");
  }
  const entries = o.entries.map((item, i): BundleEntryMeta => {
    if (typeof item !== "object" || item === null) throw new Error(`transfer entry ${i} is broken`);
    const e = item as Record<string, unknown>;
    const name = asString(e.name, `transfer entry ${i} name`);
    assertSafeName(name);
    return {
      name,
      offset: asNumber(e.offset, `transfer entry ${name} offset`),
      gzSize: asNumber(e.gzSize, `transfer entry ${name} length`),
      size: asNumber(e.size, `transfer entry ${name} size`),
      sha256: asString(e.sha256, `transfer entry ${name} checksum`),
    };
  });
  return {
    formatVersion: asNumber(o.formatVersion, "transfer format version"),
    app: "gmaps-scraper",
    createdAt: asString(o.createdAt, "transfer date"),
    createdWith: asString(o.createdWith, "source app version"),
    notes: Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === "string") : [],
    entries,
  };
}

/** Read and validate the index, including that every entry fits the file. */
export function readBundleManifest(file: string): BundleManifest {
  const size = fs.statSync(file).size;
  if (size < TRAILER_BYTES) throw new Error("this file is too small to be a transfer file");
  const fd = fs.openSync(file, "r");
  try {
    const tail = Buffer.alloc(TRAILER_BYTES);
    readAt(fd, tail, size - TRAILER_BYTES);
    if (tail.subarray(4).toString("latin1") !== MAGIC) {
      throw new Error("this is not a transfer file (no scraper signature at its end)");
    }
    const manifestLen = tail.readUInt32BE(0);
    if (manifestLen > MAX_MANIFEST_BYTES || TRAILER_BYTES + manifestLen > size) {
      throw new Error("the transfer file's index points outside the file — it is damaged");
    }
    const json = Buffer.alloc(manifestLen);
    readAt(fd, json, size - TRAILER_BYTES - manifestLen);
    const manifest = parseManifest(json);
    // Payload is everything before the index; entries must tile it without overlap.
    const payloadEnd = size - TRAILER_BYTES - manifestLen;
    let cursor = 0;
    for (const e of manifest.entries) {
      if (e.gzSize <= 0 || e.offset !== cursor || e.offset + e.gzSize > payloadEnd) {
        throw new Error(`the transfer file's entry "${e.name}" points outside the file`);
      }
      cursor = e.offset + e.gzSize;
    }
    return manifest;
  } finally {
    fs.closeSync(fd);
  }
}

/** True when the bundle was written by a build whose format we can read. */
export function assertReadable(manifest: BundleManifest): void {
  if (manifest.formatVersion > BUNDLE_FORMAT_VERSION) {
    throw new Error(
      `this transfer file is format ${manifest.formatVersion}, which this version of the app ` +
        `cannot read. Update the app on this machine, then restore again.`
    );
  }
}

export interface ExtractedEntry {
  name: string;
  size: number;
  /** Where it was written under `outDir`. */
  file: string;
}

/**
 * Decompress the entries `allow` accepts, verifying each checksum. Names the
 * caller rejects are reported back rather than written anywhere.
 */
export async function extractBundle(
  file: string,
  outDir: string,
  opts: {
    allow: (name: string) => boolean;
    manifest?: BundleManifest;
    onEntry?: (done: number, total: number, name: string) => void;
  }
): Promise<{ manifest: BundleManifest; written: ExtractedEntry[]; skipped: string[] }> {
  const manifest = opts.manifest ?? readBundleManifest(file);
  fs.mkdirSync(outDir, { recursive: true });
  const written: ExtractedEntry[] = [];
  const skipped: string[] = [];
  let done = 0;
  for (const e of manifest.entries) {
    if (!opts.allow(e.name)) {
      skipped.push(e.name);
      opts.onEntry?.(++done, manifest.entries.length, e.name);
      continue;
    }
    const dest = path.join(outDir, ...e.name.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const hash = createHash("sha256");
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(
        fs.createReadStream(file, { start: e.offset, end: e.offset + e.gzSize - 1 }),
        tap,
        createGunzip(),
        fs.createWriteStream(dest, { mode: 0o600 })
      );
    } catch (err) {
      fs.rmSync(dest, { force: true });
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`"${e.name}" could not be read from the transfer file: ${detail}`, {
        cause: err,
      });
    }
    if (hash.digest("hex") !== e.sha256) {
      fs.rmSync(dest, { force: true });
      throw new Error(`"${e.name}" is corrupt — its checksum does not match the transfer file`);
    }
    written.push({ name: e.name, size: e.size, file: dest });
    opts.onEntry?.(++done, manifest.entries.length, e.name);
  }
  return { manifest, written, skipped };
}
