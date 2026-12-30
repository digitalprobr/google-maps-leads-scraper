/**
 * Persistent browser identities: one BrowserContext per exit IP (proxy or
 * direct), reused across keywords, with its cookies saved to disk between
 * jobs.
 *
 * A brand-new, cookieless context for every keyword looks like a fresh bot
 * every time. A real user has one browser with accumulated Google cookies
 * (NID, consent, …) per network. So: same exit IP → same identity → same cookie
 * jar, warmed once and reused.
 *
 * Cookie files are named by a hash of the exit, so proxy credentials never
 * appear on disk in file names. Electron-free.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { BrowserContext } from "patchright";
import { identityContextOptions, parseProxy, type IdentityBrowser } from "./browser";

export function identityKey(proxyRaw: string | null): string {
  return proxyRaw ? proxyRaw.trim() : "direct";
}

export function identityFile(dir: string, key: string): string {
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
  return path.join(dir, `identity-${hash}.json`);
}

/**
 * Playwright parses the cookie file on every context build, so a truncated or
 * malformed one fails every keyword of every job on that exit. Delete anything
 * unusable instead: the exit loses its warm cookies and rebuilds them.
 */
function pruneUnusableState(file: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    fs.rmSync(file, { force: true });
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fs.rmSync(file, { force: true });
  }
}

export class IdentityPool {
  private readonly contexts = new Map<string, BrowserContext>();

  constructor(private readonly dir: string) {}

  /** Get (or create and restore) the identity for this exit. */
  async get(launched: IdentityBrowser, proxyRaw: string | null): Promise<BrowserContext> {
    const key = identityKey(proxyRaw);
    const existing = this.contexts.get(key);
    if (existing) return existing;

    fs.mkdirSync(this.dir, { recursive: true });
    const statePath = identityFile(this.dir, key);
    pruneUnusableState(statePath);
    const ctx = await launched.browser.newContext(
      identityContextOptions(launched, {
        ...(proxyRaw ? { proxy: parseProxy(proxyRaw) } : {}),
        storageStatePath: statePath,
      })
    );
    this.contexts.set(key, ctx);
    return ctx;
  }

  /** Persist each identity's cookies so the next job starts warm. */
  async save(): Promise<void> {
    for (const [key, ctx] of this.contexts) {
      const file = identityFile(this.dir, key);
      // Playwright truncates the target before writing, so a quit mid-save used
      // to leave a half-written file behind. Write aside, then swap it in.
      const tmp = `${file}.${process.pid}.saving`;
      try {
        await ctx.storageState({ path: tmp });
        fs.renameSync(tmp, file);
      } catch {
        fs.rmSync(tmp, { force: true });
      }
    }
  }

  async saveAndCloseAll(): Promise<void> {
    await this.save();
    for (const ctx of this.contexts.values()) await ctx.close().catch(() => {});
    this.contexts.clear();
  }

  /** Forget contexts after a browser crash (they died with the browser). */
  reset(): void {
    this.contexts.clear();
  }

  /** Delete a benched/burned identity's cookies (e.g. after a CAPTCHA). */
  static forget(dir: string, proxyRaw: string | null): void {
    fs.rmSync(identityFile(dir, identityKey(proxyRaw)), { force: true });
  }
}
