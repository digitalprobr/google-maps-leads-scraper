import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import type { BrowserContext, BrowserContextOptions } from "patchright";
import type { IdentityBrowser } from "./browser";
import { IdentityPool, identityFile, identityKey } from "./identity";

const WARM = { cookies: [], origins: [{ origin: "https://www.google.com", localStorage: [] }] };

function freshDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "identity-"));
}

const leftovers = (dir: string) => fs.readdirSync(dir).filter((f) => f.includes(".saving"));

/** A context whose storageState behaves like Playwright's: it writes the given path. */
function stub(dir: string, opts: { failSave?: boolean } = {}) {
  const built: BrowserContextOptions[] = [];
  const browser = {
    browser: {
      newContext: async (o: BrowserContextOptions) => {
        built.push(o);
        return {
          storageState: async ({ path: file }: { path: string }) => {
            // Playwright opens the target first, so a crash here leaves a partial file.
            fs.writeFileSync(file, JSON.stringify(WARM).slice(0, 12));
            if (opts.failSave) throw new Error("browser closed mid-save");
            fs.writeFileSync(file, JSON.stringify(WARM));
          },
          close: async () => {},
        } as unknown as BrowserContext;
      },
    },
    userAgent: "Mozilla/5.0",
    managesFingerprint: true,
  } as unknown as IdentityBrowser;
  return { browser, built, file: identityFile(dir, identityKey(null)) };
}

describe("identity files", () => {
  it("uses 'direct' when there is no proxy", () => {
    expect(identityKey(null)).toBe("direct");
  });

  it("is stable per exit and never contains credentials", () => {
    const a = identityFile("/tmp/x", identityKey("http://user:secret@1.2.3.4:8080"));
    const b = identityFile("/tmp/x", identityKey("http://user:secret@1.2.3.4:8080"));
    const c = identityFile("/tmp/x", identityKey("http://user:secret@5.6.7.8:8080"));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toMatch(/secret|user|1\.2\.3\.4/);
    expect(a).toMatch(/identity-[0-9a-f]{16}\.json$/);
  });
});

describe("IdentityPool cookie state", () => {
  it("restores a readable state file", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    fs.writeFileSync(s.file, JSON.stringify(WARM));
    await pool.get(s.browser, null);
    expect(s.built[0].storageState).toBe(s.file);
    expect(fs.existsSync(s.file)).toBe(true);
  });

  it("drops an empty state file instead of failing every context", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    fs.writeFileSync(s.file, "");
    await pool.get(s.browser, null);
    expect(fs.existsSync(s.file)).toBe(false);
    expect(s.built[0].storageState).toBeUndefined();
  });

  it("drops a truncated state file", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    fs.writeFileSync(s.file, JSON.stringify(WARM).slice(0, 12));
    await pool.get(s.browser, null);
    expect(fs.existsSync(s.file)).toBe(false);
  });

  it("drops a state file that is valid JSON but not an object", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    fs.writeFileSync(s.file, "null");
    await pool.get(s.browser, null);
    expect(fs.existsSync(s.file)).toBe(false);
  });

  it("writes the state file on save", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    await pool.get(s.browser, null);
    await pool.save();
    expect(JSON.parse(fs.readFileSync(s.file, "utf8"))).toEqual(WARM);
    expect(leftovers(dir)).toEqual([]);
  });

  it("keeps the old cookies when a save is interrupted", async () => {
    const dir = freshDir();
    const pool = new IdentityPool(dir);
    const s = stub(dir);
    await pool.get(s.browser, null);
    await pool.save();

    const broken = new IdentityPool(dir);
    const failing = stub(dir, { failSave: true });
    await broken.get(failing.browser, null);
    await broken.save();

    expect(fs.readFileSync(failing.file, "utf8")).toBe(JSON.stringify(WARM));
    expect(leftovers(dir)).toEqual([]);
  });
});
