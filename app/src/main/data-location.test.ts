import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { JobStore } from "./store/jobs";
import { ScanStore } from "./store/scan-store";
import {
  checkFolder,
  defaultDataDir,
  locationFile,
  peekDataDir,
  readChosenDir,
  resolveDataLocation,
  writeChosenDir,
} from "./data-location";

const nativeAvailable = (() => {
  try {
    new JobStore(":memory:").close();
    return true;
  } catch {
    return false;
  }
})();

let home = "";
/** A home folder of its own, so nothing here reads or writes the real ~/.gmaps-scraper. */
function fakeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gmaps-home-"));
  return dir;
}

beforeEach(() => {
  home = fakeHome();
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("choosing the data folder", () => {
  it("uses the built-in folder when nothing was recorded", () => {
    const loc = resolveDataLocation({ home, env: "" });
    expect(loc).toEqual({ dir: defaultDataDir(home), source: "default", note: null });
    expect(locationFile(defaultDataDir(home))).toBe(
      path.join(home, ".gmaps-scraper", "location.json")
    );
  });

  it("records a folder and opens it next time", () => {
    const target = path.join(home, "ssd", "leads");
    fs.mkdirSync(target, { recursive: true });
    const pointer = locationFile(defaultDataDir(home));

    writeChosenDir(target, pointer);
    expect(readChosenDir(pointer)).toBe(target);

    const loc = resolveDataLocation({ home, env: "", pointer });
    expect(loc.dir).toBe(target);
    expect(loc.source).toBe("chosen");
    expect(loc.note).toBeNull();
  });

  it("lets GMAPS_DATA_DIR overrule the recorded folder", () => {
    const target = path.join(home, "ssd");
    const fromEnv = path.join(home, "env-data");
    fs.mkdirSync(target, { recursive: true });
    const pointer = locationFile(defaultDataDir(home));
    writeChosenDir(target, pointer);

    expect(resolveDataLocation({ home, env: fromEnv, pointer }).dir).toBe(fromEnv);
    expect(resolveDataLocation({ home, env: fromEnv, pointer }).source).toBe("env");
  });

  it("works in the default folder when the drive the pointer names is gone", () => {
    const missing = path.join(home, "not-mounted", "leads");
    const pointer = locationFile(defaultDataDir(home));
    writeChosenDir(missing, pointer);

    const loc = resolveDataLocation({ home, env: "", pointer });
    expect(loc.dir).toBe(defaultDataDir(home));
    expect(loc.source).toBe("default");
    // The note has to say the folder is unreachable rather than lost.
    expect(loc.note).toContain(missing);
    expect(loc.note).toMatch(/cannot use|until/i);
    expect(loc.note).toMatch(/Nothing was deleted/i);
  });

  it("treats a pointer back at the default folder as no choice at all", () => {
    const pointer = locationFile(defaultDataDir(home));
    writeChosenDir(defaultDataDir(home), pointer);
    const loc = resolveDataLocation({ home, env: "", pointer });
    expect(loc.source).toBe("default");
  });

  it("ignores a pointer file it cannot read", () => {
    const pointer = locationFile(defaultDataDir(home));
    fs.mkdirSync(path.dirname(pointer), { recursive: true });
    fs.writeFileSync(pointer, "not json at all");
    expect(readChosenDir(pointer)).toBeNull();
    expect(resolveDataLocation({ home, env: "", pointer }).source).toBe("default");

    fs.writeFileSync(pointer, JSON.stringify({ version: 1, dir: 42 }));
    expect(readChosenDir(pointer)).toBeNull();
  });

  it("clears the pointer, which puts the app back on the default folder", () => {
    const target = path.join(home, "ssd");
    fs.mkdirSync(target, { recursive: true });
    const pointer = locationFile(defaultDataDir(home));
    writeChosenDir(target, pointer);
    writeChosenDir(null, pointer);

    expect(fs.existsSync(pointer)).toBe(false);
    expect(resolveDataLocation({ home, env: "", pointer }).dir).toBe(defaultDataDir(home));
  });

  it("creates the default folder for the pointer it holds", () => {
    const pointer = locationFile(defaultDataDir(home));
    expect(fs.existsSync(defaultDataDir(home))).toBe(false);
    writeChosenDir(null, pointer); // clearing a missing pointer must not throw
    expect(fs.existsSync(defaultDataDir(home))).toBe(true);
  });
});

describe("refusing an unlucky folder", () => {
  it("refuses a relative path", () => {
    expect(checkFolder("leads", { home }).ok).toBe(false);
  });

  it("refuses the home folder itself, where the databases would scatter", () => {
    const check = checkFolder(home, { home });
    expect(check.ok).toBe(false);
    expect(check.reason).toMatch(/home folder itself/i);
  });

  it("refuses the top of a drive", () => {
    expect(checkFolder(path.parse(home).root, { home }).ok).toBe(false);
  });

  it("refuses a folder inside the app, which an update replaces", () => {
    const bundle = path.join(home, "App.app", "Contents", "Resources");
    fs.mkdirSync(bundle, { recursive: true });
    const check = checkFolder(path.join(bundle, "data"), { home, forbidden: [bundle] });
    expect(check.ok).toBe(false);
    expect(check.reason).toMatch(/belongs to the app/i);
  });

  it("refuses a folder that is not there, and one that is not a folder", () => {
    expect(checkFolder(path.join(home, "ghost"), { home }).reason).toMatch(/no folder at/i);

    const file = path.join(home, "afile");
    fs.writeFileSync(file, "x");
    expect(checkFolder(file, { home }).reason).toMatch(/not a folder/i);
  });

  it("calls the built-in folder a usable one that means clearing the choice", () => {
    const check = checkFolder(defaultDataDir(home), { home });
    expect(check).toEqual({ ok: true, reason: "", isDefault: true });
  });

  it("accepts a plain writable folder", () => {
    const target = path.join(home, "Leads 2026");
    fs.mkdirSync(target);
    expect(checkFolder(target, { home }).ok).toBe(true);
  });
});

describe("looking inside a folder before switching to it", () => {
  it("reads as empty when nothing is there yet", () => {
    const target = path.join(home, "fresh");
    fs.mkdirSync(target);
    const peek = peekDataDir(target);
    expect(peek.exists).toBe(true);
    expect(peek.writable).toBe(true);
    expect(peek.databases).toEqual([]);
    expect(peek.jobs).toBe(0);
    expect(peek.error).toBeNull();
  });

  it("says there is nothing to see for a folder that is not there", () => {
    expect(peekDataDir(path.join(home, "ghost")).exists).toBe(false);
  });

  it("counts the jobs and leads already in a folder", () => {
    if (!nativeAvailable) return; // the real stores need a Node-ABI sqlite binding
    const target = path.join(home, "other-machine");
    fs.mkdirSync(target, { recursive: true });

    const jobs = new JobStore(path.join(target, "jobs.db"));
    jobs.create({
      id: "job-paused",
      name: "Jeddah cafés",
      date: "2026-12-21T00:00:00Z",
      status: "paused",
      data: { keywords: ["cafe"] },
    });
    jobs.create({
      id: "job-done",
      name: "Old done job",
      date: "2026-12-01T00:00:00Z",
      status: "completed",
      data: { keywords: ["bakery"] },
    });
    jobs.close();

    const scan = new ScanStore(path.join(target, "scan.db"));
    scan.addPlace("job-paused", "cafe", {
      title: "Cafe One",
      link: "https://maps.google.com/?cid=1",
      dataId: "1",
      latitude: 21.5,
      longitude: 39.2,
      phone: "",
    } as never);
    scan.close();

    const peek = peekDataDir(target);
    expect(peek.jobs).toBe(2);
    expect(peek.waiting).toBe(1);
    expect(peek.leads).toBe(1);
    expect(peek.databases).toEqual(["jobs.db", "scan.db"]);
    expect(peek.bytes).toBeGreaterThan(0);
  });

  it("reports a file that only has the database name", () => {
    const target = path.join(home, "wrong-file");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "jobs.db"), "i am a csv with a bad name");

    const peek = peekDataDir(target);
    expect(peek.databases).toEqual(["jobs.db"]);
    expect(peek.jobs).toBe(0);
    // Not a claim that the folder is empty: it could not read it.
    expect(peek.leads).toBe(0);
  });
});
