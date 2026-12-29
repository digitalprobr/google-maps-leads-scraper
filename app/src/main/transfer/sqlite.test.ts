import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import { JobStore } from "../store/jobs";
import { ScanStore } from "../store/scan-store";
import { backupDatabaseInto, isSqliteDatabase, mergeDatabaseInto, withDatabase } from "./sqlite";

// The native binding only loads under a real Node ABI (see scripts/test-sqlite-binding.mjs).
let nativeAvailable = true;
try {
  new JobStore(":memory:").close();
} catch {
  nativeAvailable = false;
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "transfer-sqlite-"));
}

const UUID = "6f1a2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";
const OTHER = "1a2b3c4d-5e6f-4a70-8b81-92c3d4e5f6a7";

function job(id: string, status = "paused") {
  return {
    id,
    name: `Job ${id}`,
    date: "2026-01-01T00:00:00Z",
    status,
    data: { keywords: ["plumber"] },
  };
}

describe.skipIf(!nativeAvailable)("transfer sqlite", () => {
  it("spots a database by its header rather than its name", () => {
    const dir = tmpDir();
    const db = path.join(dir, "renamed-as-txt");
    new JobStore(db).close();
    fs.writeFileSync(path.join(dir, "results.csv"), "name,phone\n");
    expect(isSqliteDatabase(db)).toBe(true);
    expect(isSqliteDatabase(path.join(dir, "results.csv"))).toBe(false);
    expect(isSqliteDatabase(path.join(dir, "missing.db"))).toBe(false);
  });

  it("copies rows committed through a WAL connection", async () => {
    const dir = tmpDir();
    const live = path.join(dir, "jobs.db");
    const store = new JobStore(live);
    store.create(job(UUID));
    const dest = path.join(dir, "snapshot.db");
    await backupDatabaseInto(live, dest);
    store.create(job(OTHER)); // after the snapshot: must not appear in it
    store.close();

    expect(
      withDatabase(
        dest,
        (db) => db.prepare("SELECT id FROM jobs").all() as Array<{ id: string }>
      ).map((r) => r.id)
    ).toEqual([UUID]);
  });

  it("merges the other machine's rows without touching these", () => {
    const dir = tmpDir();
    // Machine A: two jobs and a checkpoint.
    const a = path.join(dir, "a");
    fs.mkdirSync(a);
    const aJobs = new JobStore(path.join(a, "jobs.db"));
    aJobs.create(job(UUID));
    aJobs.create(job(OTHER));
    aJobs.close();
    const aScan = new ScanStore(path.join(a, "scan.db"));
    aScan.upsertTile(UUID, {
      keyword: "plumber",
      tile: 1,
      parent: null,
      phase: "base",
      depth: 0,
      lat: 24.7,
      lon: 46.7,
      zoom: 15,
      sizeKm: 1,
      status: "ok",
      results: 20,
      newResults: 20,
      inTile: 18,
      attempts: 1,
      httpStatus: 200,
      detail: null,
    });
    aScan.close();

    // Machine B: one of the two jobs already, and its own extra.
    const b = path.join(dir, "b");
    fs.mkdirSync(b);
    const bJobs = new JobStore(path.join(b, "jobs.db"));
    bJobs.create(job(UUID, "interrupted"));
    bJobs.create(job(OTHER, "completed"));
    bJobs.close();
    const bScan = new ScanStore(path.join(b, "scan.db"));
    bScan.close();

    const merges = mergeDatabaseInto(path.join(a, "jobs.db"), path.join(b, "jobs.db"));
    const jobsMerge = merges.find((m) => m.table === "jobs");
    expect(jobsMerge).toMatchObject({ sourceRows: 2, copied: 0, skipped: 2 });

    const tiles = mergeDatabaseInto(path.join(a, "scan.db"), path.join(b, "scan.db"));
    expect(tiles.find((m) => m.table === "tiles")).toMatchObject({
      sourceRows: 1,
      copied: 1,
      skipped: 0,
    });
    expect(
      withDatabase(
        path.join(b, "scan.db"),
        (db) =>
          (
            db.prepare("SELECT status, results FROM tiles WHERE tile = 1").all() as Array<{
              status: string;
              results: number;
            }>
          ).length
      )
    ).toBe(1);
  });

  it("keeps a row already here instead of the older one from the file", () => {
    const dir = tmpDir();
    const a = path.join(dir, "a.db");
    const b = path.join(dir, "b.db");
    const src = new JobStore(a);
    src.create(job(UUID, "paused"));
    src.close();
    const live = new JobStore(b);
    live.create(job(UUID, "completed"));
    live.close();

    mergeDatabaseInto(a, b);
    expect(
      withDatabase(b, (db) => db.prepare("SELECT status FROM jobs WHERE id = ?").get(UUID))
    ).toEqual({ status: "completed" });
  });

  it("reports a table this build does not have instead of failing the restore", () => {
    const dir = tmpDir();
    const a = path.join(dir, "new.db");
    const b = path.join(dir, "old.db");
    new JobStore(a).close();
    new JobStore(b).close();
    withDatabase(b, (db) => db.exec("CREATE TABLE future_ledgers (id TEXT PRIMARY KEY)"));
    const merges = mergeDatabaseInto(b, a);
    const note = merges.find((m) => m.table === "future_ledgers");
    expect(note?.note).toMatch(/no such table/i);
  });

  it("skips a table with no primary key, where every restore would double the rows", () => {
    const dir = tmpDir();
    const a = path.join(dir, "src.db");
    const b = path.join(dir, "dst.db");
    withDatabase(a, (db) => {
      db.exec("CREATE TABLE notes (body TEXT)");
      db.prepare("INSERT INTO notes VALUES ('one')").run();
    });
    withDatabase(b, (db) => db.exec("CREATE TABLE notes (body TEXT)"));

    const merge = mergeDatabaseInto(a, b).find((m) => m.table === "notes");
    expect(merge?.note).toMatch(/primary key/i);
    expect(withDatabase(b, (db) => db.prepare("SELECT COUNT(*) AS n FROM notes").get())).toEqual({
      n: 0,
    });
  });

  it("carries the columns the local schema knows and drops the rest", () => {
    const dir = tmpDir();
    const a = path.join(dir, "src.db");
    const b = path.join(dir, "dst.db");
    withDatabase(a, (db) => {
      db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT, extra TEXT)");
      db.prepare("INSERT INTO kv VALUES ('a','b','c')").run();
    });
    withDatabase(b, (db) => db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)"));

    const merge = mergeDatabaseInto(a, b).find((m) => m.table === "kv");
    expect(merge).toMatchObject({ sourceRows: 1, copied: 1, skipped: 0 });
    expect(withDatabase(b, (db) => db.prepare("SELECT * FROM kv").get())).toEqual({
      k: "a",
      v: "b",
    });
  });

  it("refuses a database file that is not one", () => {
    const dir = tmpDir();
    const junk = path.join(dir, "junk.db");
    fs.writeFileSync(junk, "this is not sqlite at all, not even close to a header");
    const target = path.join(dir, "jobs.db");
    new JobStore(target).close();
    expect(() => mergeDatabaseInto(junk, target)).toThrow(/damaged|not a database|file is not/i);
  });
});
