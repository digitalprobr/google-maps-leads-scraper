import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  assertReadable,
  BUNDLE_FORMAT_VERSION,
  bundleFileName,
  extractBundle,
  readBundleManifest,
  writeBundle,
} from "./bundle";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bundle-test-"));
}

/** Write one real bundle and hand back its path, for the reader's tests. */
async function writeBundleThenRead(dir: string, name: string, content: string): Promise<string> {
  const src = writeSource(dir, name, content);
  const dest = path.join(dir, "written.gmt");
  await writeBundle(dest, { entries: [{ name, file: src }], createdWith: "2.7.0" });
  return dest;
}

function writeSource(dir: string, name: string, content: string): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

/** A bundle laid out by hand, to test what the reader refuses. */
function craft(dir: string, manifest: unknown, payload: Buffer): string {
  const json = Buffer.from(JSON.stringify(manifest), "utf-8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length, 0);
  const file = path.join(dir, "crafted.gmt");
  fs.writeFileSync(file, Buffer.concat([payload, json, len, Buffer.from("GMAPSBND", "latin1")]));
  return file;
}

const baseManifest = (entries: unknown[]) => ({
  formatVersion: BUNDLE_FORMAT_VERSION,
  app: "gmaps-scraper",
  createdAt: "2026-12-30T00:00:00Z",
  createdWith: "2.7.0",
  notes: [],
  entries,
});

describe("bundle container", () => {
  it("round-trips every file, including nested names", async () => {
    const dir = tmpDir();
    const a = writeSource(dir, "a.txt", "jobs table rows");
    const b = writeSource(dir, "deep/nested.csv", "name,phone\nX,1\n");
    const empty = writeSource(dir, "empty.json", "");
    const dest = path.join(dir, "out.gmt");

    const manifest = await writeBundle(dest, {
      entries: [
        { name: "a.txt", file: a },
        { name: "deep/nested.csv", file: b },
        { name: "empty.json", file: empty },
      ],
      createdWith: "2.7.0",
      notes: ["proxy credentials travel with this file"],
    });
    expect(manifest.entries.map((e) => e.name)).toEqual(["a.txt", "deep/nested.csv", "empty.json"]);
    expect(manifest.entries[2]!.size).toBe(0);

    const read = readBundleManifest(dest);
    expect(read.createdWith).toBe("2.7.0");
    expect(read.notes).toEqual(["proxy credentials travel with this file"]);

    const out = path.join(dir, "extracted");
    const { written, skipped } = await extractBundle(dest, out, { allow: () => true });
    expect(skipped).toEqual([]);
    expect(written.map((w) => w.name)).toEqual(["a.txt", "deep/nested.csv", "empty.json"]);
    expect(fs.readFileSync(path.join(out, "a.txt"), "utf-8")).toBe("jobs table rows");
    expect(fs.readFileSync(path.join(out, "deep/nested.csv"), "utf-8")).toBe("name,phone\nX,1\n");
    expect(fs.existsSync(path.join(out, "empty.json"))).toBe(true);
  });

  it("shrinks repetitive checkpoint bytes", async () => {
    const dir = tmpDir();
    const big = writeSource(dir, "scan.txt", "place,".padEnd(200_000, "x"));
    const dest = path.join(dir, "out.gmt");
    await writeBundle(dest, { entries: [{ name: "scan.txt", file: big }], createdWith: "2.7.0" });
    const raw = fs.readFileSync(big);
    expect(fs.statSync(dest).size).toBeLessThan(raw.length / 10);
  });

  it("writes only for the owner, since it holds credentials", async () => {
    const dir = tmpDir();
    const src = writeSource(dir, "plugins.json", "{}");
    const dest = path.join(dir, "out.gmt");
    await writeBundle(dest, {
      entries: [{ name: "plugins.json", file: src }],
      createdWith: "2.7.0",
    });
    // NTFS has no owner-only mode bits (a plain file reports 0o666 there), so this
    // is a POSIX claim only: on Windows the file simply inherits the folder's ACL.
    if (process.platform === "win32") {
      expect(fs.existsSync(dest)).toBe(true);
    } else {
      expect(fs.statSync(dest).mode & 0o777).toBe(0o600);
    }
  });

  it("lets the caller leave names it does not recognise on disk", async () => {
    const dir = tmpDir();
    const src = writeSource(dir, "jobs.db", "abc");
    const other = writeSource(dir, "future.bin", "zzz");
    const dest = path.join(dir, "out.gmt");
    await writeBundle(dest, {
      entries: [
        { name: "jobs.db", file: src },
        { name: "future.bin", file: other },
      ],
      createdWith: "2.7.0",
    });
    const out = path.join(dir, "extracted");
    const res = await extractBundle(dest, out, { allow: (n) => n === "jobs.db" });
    expect(res.written.map((w) => w.name)).toEqual(["jobs.db"]);
    expect(res.skipped).toEqual(["future.bin"]);
    expect(fs.existsSync(path.join(out, "future.bin"))).toBe(false);
  });

  it("refuses a file that is not a bundle", async () => {
    const dir = tmpDir();
    const csv = path.join(dir, "results.csv");
    fs.writeFileSync(csv, "name,phone\n");
    expect(() => readBundleManifest(csv)).toThrow(/not a transfer file|too small/i);
  });

  it("refuses an index that points outside the file", async () => {
    const dir = tmpDir();
    const payload = Buffer.from("irrelevant bytes");
    const file = craft(
      dir,
      baseManifest([
        {
          name: "jobs.db",
          offset: 0,
          gzSize: 999_999,
          size: 10,
          sha256: "0".repeat(64),
        },
      ]),
      payload
    );
    expect(() => readBundleManifest(file)).toThrow(/points outside/i);
  });

  it("refuses an entry name that would escape the folder being restored into", async () => {
    const dir = tmpDir();
    const file = craft(
      dir,
      baseManifest([
        { name: "../evil.txt", offset: 0, gzSize: 10, size: 10, sha256: "0".repeat(64) },
      ]),
      Buffer.from("0123456789")
    );
    expect(() => readBundleManifest(file)).toThrow(/unsafe path/i);

    const src = writeSource(dir, "a.txt", "x");
    await expect(
      writeBundle(path.join(dir, "nope.gmt"), {
        entries: [{ name: "data/../../etc/passwd", file: src }],
        createdWith: "2.7.0",
      })
    ).rejects.toThrow(/unsafe path/i);
  });

  it("refuses a bundle written by a build whose layout it cannot read", async () => {
    const dir = tmpDir();
    const manifest = readBundleManifest(await writeBundleThenRead(dir, "a.txt", "x"));
    expect(() => assertReadable(manifest)).not.toThrow();
    expect(() => assertReadable({ ...manifest, formatVersion: BUNDLE_FORMAT_VERSION + 1 })).toThrow(
      /newer app version|cannot read/i
    );
  });

  it("catches a payload changed after writing", async () => {
    const dir = tmpDir();
    const src = writeSource(dir, "jobs.db", "keep this row exactly");
    const dest = path.join(dir, "out.gmt");
    await writeBundle(dest, { entries: [{ name: "jobs.db", file: src }], createdWith: "2.7.0" });
    // Flip one byte inside the only payload, leaving the index intact.
    const bytes = fs.readFileSync(dest);
    bytes[0] = bytes[0]! ^ 0xff;
    fs.writeFileSync(dest, bytes);
    await expect(extractBundle(dest, path.join(dir, "x"), { allow: () => true })).rejects.toThrow(
      /corrupt|could not be read/i
    );
  });

  it("refuses to list the same name twice", async () => {
    const dir = tmpDir();
    const src = writeSource(dir, "a.txt", "x");
    await expect(
      writeBundle(path.join(dir, "out.gmt"), {
        entries: [
          { name: "a.txt", file: src },
          { name: "a.txt", file: src },
        ],
        createdWith: "2.7.0",
      })
    ).rejects.toThrow(/listed twice/i);
  });

  it("names the suggested download after the day and the version", () => {
    expect(bundleFileName("2.7.0", new Date("2026-12-30T09:00:00Z"))).toBe(
      "gmaps-transfer-2026-12-30-2.7.0.gmt"
    );
    expect(bundleFileName("2.8.0-beta 1")).toMatch(
      /^gmaps-transfer-\d{4}-\d{2}-\d{2}-2\.8\.0-beta-1\.gmt$/
    );
  });
});
