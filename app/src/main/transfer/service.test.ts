import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import { JobStore } from "../store/jobs";
import { ScanStore } from "../store/scan-store";
import { PluginSettingsStore, SECRET_MASK } from "../plugins/settings";
import { TransferService, type SettingsPort } from "./service";

let nativeAvailable = true;
try {
  new JobStore(":memory:").close();
} catch {
  nativeAvailable = false;
}

const RUNNING = "6f1a2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";
const PAUSED = "1a2b3c4d-5e6f-4a70-8b81-92c3d4e5f6a7";
const DONE = "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e";

function tile(jobId: string, index: number, status: string) {
  return {
    jobId,
    t: {
      keyword: "plumber",
      tile: index,
      parent: null,
      phase: "base",
      depth: 0,
      lat: 24.7 + index / 1000,
      lon: 46.7,
      zoom: 15,
      sizeKm: 1,
      status,
      results: status === "ok" ? 20 : 0,
      newResults: status === "ok" ? 20 : 0,
      inTile: status === "ok" ? 18 : 0,
      attempts: 1,
      httpStatus: 200,
      detail: null,
    },
  };
}

/** A machine's data folder, built the way the app builds it: stores open at startup. */
function machine(dir: string) {
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  fs.mkdirSync(path.join(dir, "identities"), { recursive: true });
  const jobs = new JobStore(path.join(dir, "jobs.db"));
  const scan = new ScanStore(path.join(dir, "scan.db"));
  const settingsFile = path.join(dir, "plugins.json");
  // Reversible fake cipher: whatever the bundle carries can be read back, so a
  // leak of the sealed form is detectable in the test.
  const settings = new PluginSettingsStore(settingsFile, {
    encrypt: (plain) => plain,
    decrypt: (stored) => stored,
  });
  return { dir, jobs, scan, settings, settingsFile };
}

type Machine = ReturnType<typeof machine>;

function portFor(m: Machine): SettingsPort {
  return {
    getPublic: () => m.settings.getPublic(),
    update: (patch) => m.settings.update(patch),
    secretMask: SECRET_MASK,
    // The real list comes from the exporter registry; nothing here is one.
    secretFieldsFor: () => [],
  };
}

function serviceFor(m: Machine, running = () => 0) {
  return new TransferService({
    dataDir: m.dir,
    appVersion: "2.7.0",
    settings: portFor(m),
    runningJobs: running,
  });
}

function seedSource(m: Machine): void {
  m.jobs.create({
    id: RUNNING,
    name: "Riyadh plumbers",
    date: "2026-12-20T00:00:00Z",
    status: "running",
    data: { keywords: ["plumber"], resume_at: "2026-12-30T06:00:00Z", proxies: [] },
  });
  m.jobs.create({
    id: PAUSED,
    name: "Jeddah cafés",
    date: "2026-12-21T00:00:00Z",
    status: "paused",
    data: { keywords: ["cafe"], failure_reason: "captcha" },
  });
  m.jobs.create({
    id: DONE,
    name: "Old done job",
    date: "2026-12-01T00:00:00Z",
    status: "completed",
    data: { keywords: ["bakery"] },
  });
  for (const i of [0, 1, 2]) {
    const { jobId, t } = tile(RUNNING, i, i === 0 ? "ok" : "queued");
    m.scan.upsertTile(jobId, t);
  }
  m.scan.addPlace(RUNNING, "plumber", {
    title: "Al Badi Plumbing",
    link: "https://maps.google.com/?cid=1",
    dataId: "1",
    latitude: 24.71,
    longitude: 46.71,
    phone: "+966500000001",
    email: "a@b.com",
  } as never);
  fs.writeFileSync(
    path.join(m.dir, "data", `${RUNNING}.csv`),
    "name,phone\nAl Badi,+966500000001\n"
  );
  fs.writeFileSync(
    path.join(m.dir, "identities", "identity-0123456789abcdef.json"),
    JSON.stringify({ cookies: [{ name: "NID", value: "warm" }] })
  );
  m.settings.update({
    defaultProxies: ["http://u:p@proxy.example:9876"],
    maxConcurrentJobs: 3,
    kasaro: { enabled: true, key: "rp1_SUPERSECRET", target: "US", sessions: 5 },
  });
}

describe.skipIf(!nativeAvailable)("transfer service", () => {
  function pair(): { a: Machine; b: Machine; dir: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "transfer-svc-"));
    const a = machine(path.join(root, "a"));
    const b = machine(path.join(root, "b"));
    // The other machine has a key of its own, which must not be overwritten.
    b.settings.update({ kasaro: { enabled: false, key: "rp1_LOCALKEY", target: "", sessions: 4 } });
    return { a, b, dir: root };
  }

  it("exports a resumable snapshot and reports what stayed behind", async () => {
    const { a } = pair();
    seedSource(a);
    const dest = path.join(a.dir, "out.gmt");
    const summary = await serviceFor(a, () => 1).exportTo(dest);

    expect(fs.existsSync(dest)).toBe(true);
    // One job waits for a resume here; the running one is live, not waiting.
    expect(summary.counts).toMatchObject({ jobs: 3, resumable: 1 });
    expect(summary.included.map((e) => e.name)).toContain("jobs.db");
    expect(summary.included.map((e) => e.name)).toContain(`data/${RUNNING}.csv`);
    // Cookie jars are opt-in.
    expect(summary.included.map((e) => e.name)).not.toContain(
      "identities/identity-0123456789abcdef.json"
    );
    expect(summary.secretsLeftBehind).toContain("Kasaro proxy key");
    expect(summary.notes.join(" ")).toMatch(/still running/i);
    expect(summary.notes.join(" ")).toMatch(/credentials/i);
  });

  it("never writes the keychain-sealed key into the file", async () => {
    const { a } = pair();
    seedSource(a);
    const dest = path.join(a.dir, "out.gmt");
    await serviceFor(a).exportTo(dest);
    // Every entry is gzipped, so a plain search would prove nothing: decompress all.
    const { extractBundle } = await import("./bundle");
    const out = path.join(a.dir, "peek");
    const { written } = await extractBundle(dest, out, { allow: () => true });
    const plugins = written.find((w) => w.name === "plugins.json");
    expect(plugins).toBeTruthy();
    const text = fs.readFileSync(plugins!.file, "utf-8");
    expect(text).not.toContain("rp1_SUPERSECRET");
    expect(JSON.parse(text).kasaro.key).toBe("");
    expect(JSON.parse(text).mcp.token).toBe("");
  });

  it("restores jobs, checkpoints and files, and waits for a deliberate resume", async () => {
    const { a, b } = pair();
    seedSource(a);
    const file = path.join(a.dir, "out.gmt");
    await serviceFor(a).exportTo(file);

    const steps: string[] = [];
    const target = new TransferService({
      dataDir: b.dir,
      appVersion: "2.7.0",
      settings: portFor(b),
      runningJobs: () => 0,
      onProgress: (p) => steps.push(p.step),
    });
    const summary = await target.importFrom(file);

    expect(summary.newJobs).toBe(3);
    expect(summary.existingJobs).toBe(0);
    expect(steps.length).toBeGreaterThan(0);

    const bJobs = new JobStore(path.join(b.dir, "jobs.db"));
    const running = bJobs.get(RUNNING);
    // A job the old machine left "running" never ran to the end here.
    expect(running?.status).toBe("interrupted");
    expect(running?.data.resume_at).toBeNull();
    expect(bJobs.get(PAUSED)?.status).toBe("paused");
    expect(bJobs.get(DONE)?.status).toBe("completed");
    bJobs.close();

    const bScan = new ScanStore(path.join(b.dir, "scan.db"));
    expect(bScan.tiles(RUNNING, "plumber")).toHaveLength(3);
    expect(bScan.places(RUNNING)[0]?.title).toBe("Al Badi Plumbing");
    bScan.close();

    expect(fs.readFileSync(path.join(b.dir, "data", `${RUNNING}.csv`), "utf-8")).toContain(
      "Al Badi"
    );
    expect(summary.counts).toMatchObject({ jobs: 3, resumable: 2 });

    // Settings travel; this machine's own secret stays.
    const after = b.settings.get();
    expect(after.defaultProxies).toEqual(["http://u:p@proxy.example:9876"]);
    expect(after.maxConcurrentJobs).toBe(3);
    expect(after.kasaro.key).toBe("rp1_LOCALKEY");
    expect(after.kasaro).toMatchObject({ enabled: true, target: "US", sessions: 5 });
    expect(summary.notes.join(" ")).toMatch(/cannot leave a keychain/i);
  });

  it("leaves a job already here with the progress this machine has", async () => {
    const { a, b } = pair();
    seedSource(a);
    const file = path.join(a.dir, "out.gmt");
    await serviceFor(a).exportTo(file);

    // This machine already resumed that job further than the file did.
    const bJobs = new JobStore(path.join(b.dir, "jobs.db"));
    bJobs.create({
      id: RUNNING,
      name: "Riyadh plumbers",
      date: "2026-12-20T00:00:00Z",
      status: "paused",
      data: { keywords: ["plumber"] },
    });
    bJobs.close();
    const bScan = new ScanStore(path.join(b.dir, "scan.db"));
    const { jobId, t } = tile(RUNNING, 0, "ok");
    bScan.upsertTile(jobId, { ...t, results: 999 });
    bScan.close();

    const summary = await serviceFor(b).importFrom(file);
    expect(summary.existingJobs).toBe(1);
    expect(summary.newJobs).toBe(2);
    expect(summary.notes.join(" ")).toMatch(/already on this machine/i);

    const after = new ScanStore(path.join(b.dir, "scan.db"));
    const first = after.tiles(RUNNING, "plumber").find((x) => x.tile === 0);
    expect(first?.results).toBe(999);
    after.close();
  });

  it("is harmless to restore the same file twice", async () => {
    const { a, b } = pair();
    seedSource(a);
    const file = path.join(a.dir, "out.gmt");
    await serviceFor(a).exportTo(file);
    const svc = serviceFor(b);

    const first = await svc.importFrom(file);
    const second = await svc.importFrom(file);
    expect(second.newJobs).toBe(0);
    expect(second.existingJobs).toBe(first.newJobs);

    const bScan = new ScanStore(path.join(b.dir, "scan.db"));
    expect(bScan.tiles(RUNNING, "plumber")).toHaveLength(3);
    expect(bScan.places(RUNNING)).toHaveLength(1);
    bScan.close();
    expect(fs.readdirSync(path.join(b.dir, "data")).filter((f) => f.endsWith(".csv"))).toEqual([
      `${RUNNING}.csv`,
    ]);
  });

  it("carries cookie jars only when they were included", async () => {
    const { a, b } = pair();
    seedSource(a);
    const file = path.join(a.dir, "with-identities.gmt");
    await serviceFor(a).exportTo(file, { includeIdentities: true });
    const summary = await serviceFor(b).importFrom(file);
    expect(summary.identitiesWritten).toBe(1);
    expect(fs.existsSync(path.join(b.dir, "identities", "identity-0123456789abcdef.json"))).toBe(
      true
    );
  });

  it("refuses anything that is not a transfer file", async () => {
    const { b } = pair();
    const csv = path.join(b.dir, "leads.csv");
    fs.writeFileSync(csv, "name,phone\nX,1\nY,2\n");
    await expect(serviceFor(b).importFrom(csv)).rejects.toThrow(/transfer file/i);
  });

  it("refuses a transfer file from a newer format instead of half-restoring", async () => {
    const { a, b } = pair();
    seedSource(a);
    const file = path.join(a.dir, "out.gmt");
    await serviceFor(a).exportTo(file);
    const { BUNDLE_FORMAT_VERSION } = await import("./bundle");
    // Rewind the file's format number by rebuilding its tail.
    const bytes = fs.readFileSync(file);
    const tail = bytes.subarray(bytes.length - 12);
    const manifestLen = tail.readUInt32BE(0);
    const start = bytes.length - 12 - manifestLen;
    const manifest = JSON.parse(bytes.subarray(start, bytes.length - 12).toString("utf-8"));
    manifest.formatVersion = BUNDLE_FORMAT_VERSION + 1;
    const json = Buffer.from(JSON.stringify(manifest), "utf-8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(json.length, 0);
    fs.writeFileSync(
      file,
      Buffer.concat([bytes.subarray(0, start), json, len, Buffer.from("GMAPSBND", "latin1")])
    );
    await expect(serviceFor(b).importFrom(file)).rejects.toThrow(/newer app version|cannot read/i);
  });
});
