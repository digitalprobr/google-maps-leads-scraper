/**
 * The two waits, tested offline.
 *
 * `scrapeWebsiteData` reads a rendered DOM, so a unit test cannot hand it a
 * string. Instead the fake below serves the same fixture files the timing run
 * opens in a real browser, and answers the calls that decide how long a lead
 * costs: `waitForFunction` (both waits, run for real against a stub document
 * that shows what the page has rendered by now) and `evaluate` (the extraction,
 * done with the module's own regexes over that same text).
 */
import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "patchright";
import {
  CONTACT_PATH_HINTS,
  dedupePhones,
  dedupeValidEmails,
  EMAIL_REGEX,
  PHONE_REGEX,
  scrapeWebsiteData,
  settle,
  settleContact,
  SOCIAL_DOMAINS,
} from "./website-scraper";

interface PlanStep {
  at?: number;
  into?: string;
  html?: string;
  show?: string;
  every?: number;
}

const FIXTURES = path.join(__dirname, "__fixtures__/enrich");

function readPlan(html: string): PlanStep[] {
  const json = html.match(/<script[^>]*id="hydrate-plan"[^>]*>([\s\S]*?)<\/script>/i)?.[1] ?? "[]";
  return JSON.parse(json) as PlanStep[];
}

/** The page HTML without any script body, which a visitor never reads. */
function stripScripts(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ");
}

/**
 * The text a real page would show at `now`: the file as loaded, minus blocks
 * still hidden, plus whatever the plan had injected by then.
 */
function visibleAt(html: string, plan: PlanStep[], now: number): string {
  let text = stripScripts(html).replace(/<style[\s\S]*?<\/style>/gi, " ");
  // A `hidden` block or a `.lazy-hidden` class is not innerText yet.
  text = text.replace(/<(div|p|section)[^>]*\bhidden\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  text = text.replace(/<(p|div)[^>]*class="[^"]*lazy-hidden[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi, (m) =>
    plan.some((s) => s.show && m.includes(s.show.slice(1)) && (s.at ?? Infinity) <= now) ? m : " "
  );
  for (const step of plan) {
    if (step.html && (step.at ?? Infinity) <= now) text += " " + step.html;
  }
  return text;
}

/** Links the extraction sees: rendered content plus page source, which is
 *  what the module's own innerHTML scan reads. */
function hrefsAt(html: string, plan: PlanStep[], now: number): string[] {
  const text = visibleAt(html, plan, now) + html;
  return [...text.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
}

/**
 * A page that renders one fixture file. `engine` picks the variant:
 * "plain" has no `waitForFunction` at all, "thrower" has one that fails early.
 */
function fakePage(
  fixture: string,
  opts: { engine?: "quiet" | "plain" | "thrower"; status?: number } = {}
): Page {
  const html = fs.readFileSync(path.join(FIXTURES, fixture), "utf8");
  const plan = readPlan(html);
  const start = Date.now();
  const now = () => Date.now() - start;
  let observer: ((m: { type: string }) => void) | null = null;

  for (const step of plan) {
    if (step.every) {
      const ticker = () => {
        observer?.({ type: "characterData" });
        setTimeout(ticker, step.every);
      };
      setTimeout(ticker, step.every);
    } else if (step.at !== undefined) {
      setTimeout(() => observer?.({ type: step.html ? "childList" : "attributes" }), step.at);
    }
  }

  const payload = () => {
    const text = visibleAt(html, plan, now());
    const hrefs = hrefsAt(html, plan, now());
    const emails = [
      ...hrefs
        .filter((h) => h.startsWith("mailto:"))
        .map((h) => h.slice(7).split("?")[0]!.trim().toLowerCase()),
      ...(text.match(new RegExp(EMAIL_REGEX.source, "g")) ?? []),
    ];
    const phones = [
      ...hrefs.filter((h) => h.startsWith("tel:")).map((h) => h.slice(4).trim()),
      ...(text.match(new RegExp(PHONE_REGEX.source, "g")) ?? []),
    ];
    const contactLinks = hrefs
      .filter((h) => h.startsWith("/") && CONTACT_PATH_HINTS.some((hint) => h.includes(hint)))
      .map((h) => new URL(h, "https://fixture.test").href);
    const peopleLinks = hrefs
      .filter((h) => h.startsWith("/") && h.includes("team"))
      .map((h) => new URL(h, "https://fixture.test").href);
    const description =
      html.match(/name="description"\s+content="([^"]+)"/i)?.[1] ??
      (text.match(/<p>([^<]{41,500})<\/p>/i)?.[1] ?? "").trim();
    return {
      emails: dedupeValidEmails(emails),
      phones: dedupePhones(phones),
      socials: [...new Set(hrefs.filter((h) => SOCIAL_DOMAINS.some((d) => h.includes(d))))].slice(
        0,
        8
      ),
      description: description.slice(0, 500),
      contactLinks: [...new Set(contactLinks)].slice(0, 6),
      peopleLinks: [...new Set(peopleLinks)].slice(0, 6),
    };
  };

  const as = <T>(o: T) => o as unknown as Page;
  /**
   * What an in-page wait can see at `nowMs`: the rendered text and the anchors
   * a visitor could click, so the payoff check answers the same question it does
   * in a browser instead of one the fixture happens to spell out in its source.
   */
  const docStub = (nowMs: number) => {
    const text = visibleAt(html, plan, nowMs);
    const anchors = (prefix: string) =>
      [...text.matchAll(/href="([^"]+)"/g)]
        .map((m) => m[1]!)
        .filter((h) => h.startsWith(prefix))
        .map((href) => ({ getAttribute: () => href }));
    return {
      documentElement: {},
      body: { innerText: text },
      querySelectorAll: (sel: string) => [
        ...(sel.includes("mailto") ? anchors("mailto:") : []),
        ...(sel.includes("tel:") ? anchors("tel:") : []),
      ],
    };
  };

  const base = {
    goto: async () => ({ status: () => opts.status ?? 200 }),
    waitForTimeout: async (ms: number) => {
      await new Promise((r) => setTimeout(r, ms));
    },
    // Extraction is called with the regex bundle; the people pass is called
    // with nothing and gets no names — these fixtures test the waits, not that.
    evaluate: async (_fn?: unknown, arg?: unknown) => (arg ? payload() : []),
  };

  if (opts.engine === "plain") return as(base);

  const waitForFunction = async (
    fn: (arg: unknown) => boolean,
    arg: unknown,
    options?: { timeout?: number; polling?: number }
  ) => {
    if (opts.engine === "thrower") {
      await new Promise((r) => setTimeout(r, 40));
      throw new Error("page.waitForFunction is not a function");
    }
    const cap = options?.timeout ?? 30_000;
    const poll = options?.polling ?? 100;
    // One `window` per wait, kept alive across polls like a real document, so
    // the observer installed on the first poll keeps stamping it.
    const win: { __quietAt?: number; __quietObs?: unknown } = {};
    // The predicate compares against Date.now(), so the stamps have to come
    // from the same clock; `now()` above is only for the plan's own offsets.
    const begin = Date.now();
    for (;;) {
      (globalThis as unknown as { window: unknown }).window = win;
      (globalThis as unknown as { document: unknown }).document = docStub(now());
      (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = class {
        constructor(cb: (m: { type: string }) => void) {
          observer = cb;
          win.__quietAt = Date.now();
        }
        observe() {}
      };
      const quiet = fn(arg);
      delete (globalThis as unknown as { window?: unknown }).window;
      delete (globalThis as unknown as { document?: unknown }).document;
      delete (globalThis as unknown as { MutationObserver?: unknown }).MutationObserver;
      if (quiet) return;
      if (Date.now() - begin >= cap) throw new Error("TimeoutError: waiting for function failed");
      await new Promise((r) => setTimeout(r, poll));
    }
  };

  return as({ ...base, waitForFunction });
}

/** Elapsed fake milliseconds while one lead is enriched. */
async function enrichWithClock(
  fixture: string,
  opts: Parameters<typeof fakePage>[1] = {},
  skipSubpages = false
): Promise<{ data: Awaited<ReturnType<typeof scrapeWebsiteData>>; ms: number }> {
  const t0 = Date.now();
  let done = false;
  const run = scrapeWebsiteData(fakePage(fixture, opts), `https://fixture.test/${fixture}`, {
    skipSubpages,
  }).then((data) => {
    done = true;
    return data;
  });
  // A bounded budget rather than "until no timers are left": a page that never
  // settles keeps one running, which is the behaviour under test.
  for (let spent = 0; spent < 20_000 && !done; spent += 50) await vi.advanceTimersByTimeAsync(50);
  return { data: await run, ms: Date.now() - t0 };
}

/** Elapsed fake milliseconds for one wait, measured on the page alone. */
async function waitWithClock(
  wait: (page: Page) => Promise<void>,
  fixture: string
): Promise<number> {
  const page = fakePage(fixture);
  const t0 = Date.now();
  let done = false;
  const run = wait(page).then(() => {
    done = true;
  });
  for (let spent = 0; spent < 20_000 && !done; spent += 50) await vi.advanceTimersByTimeAsync(50);
  await run;
  return Date.now() - t0;
}

describe("contact wait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const contact = (fixture: string) => waitWithClock((p) => settleContact(p, 3000), fixture);

  it("stops at the floor once a value is on screen", async () => {
    const ms = await contact("static-contact.html");
    // Old rule: a flat 3000 ms on this page, which was readable at first paint.
    expect(ms).toBeGreaterThanOrEqual(500);
    expect(ms).toBeLessThan(700);
  });

  it("stops as soon as a late script puts one on screen", async () => {
    expect(await contact("contact-hydrate-700.html")).toBeGreaterThanOrEqual(700);
    expect(await contact("spa-hydrate-1200.html")).toBeLessThan(1300);
  });

  it("waits the full old budget for a page that hydrates very late", async () => {
    const ms = await contact("spa-hydrate-2600.html");
    expect(ms).toBeGreaterThanOrEqual(2600);
    expect(ms).toBeLessThan(2750);
  });

  it("does not care whether the page ever goes quiet", async () => {
    // A heartbeat keeps the document busy forever and still yields its email at
    // load, so silence would have cost the ceiling here and the payoff does not.
    const ms = await contact("heartbeat-forever.html");
    expect(ms).toBeGreaterThanOrEqual(500);
    expect(ms).toBeLessThan(700);
  });

  it("spends the whole ceiling when nothing ever arrives", async () => {
    const ms = await contact("no-contact-ever.html");
    expect(ms).toBeGreaterThanOrEqual(3000);
    expect(ms).toBeLessThan(3100);
  });
});

describe("quiet wait", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const quiet = (fixture: string) => waitWithClock((p) => settle(p, 1000), fixture);

  it("returns when a finished page holds still", async () => {
    const ms = await quiet("static-contact.html");
    expect(ms).toBeGreaterThanOrEqual(400);
    expect(ms).toBeLessThan(600);
  });

  it("counts a class flip that reveals content as activity", async () => {
    // The block is hidden by CSS until 200 ms; innerText cannot see it before
    // that, so the attribute change has to keep the page marked busy. A wait
    // watching inserted nodes only would have returned at 400 ms instead.
    const ms = await waitWithClock((p) => settle(p, 3000), "reveal-class-200.html");
    expect(ms).toBeGreaterThanOrEqual(600);
    expect(ms).toBeLessThan(700);
  });

  it("gives up at the ceiling on a page that never settles", async () => {
    const ms = await quiet("heartbeat-forever.html");
    expect(ms).toBeGreaterThanOrEqual(1000);
    expect(ms).toBeLessThan(1100);
  });
});

describe("website enrichment with the waits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enriches a readable site without paying the old sleeps", async () => {
    const fast = await enrichWithClock("static-contact.html", {}, true);
    const before = await enrichWithClock("static-contact.html", { engine: "plain" }, true);
    expect(fast.data.emails).toContain("ola@cafemareno.pt");
    expect(fast.data.emails).toEqual(before.data.emails);
    expect(fast.data.phones).toEqual(before.data.phones);
    expect(fast.data.socials).toEqual(before.data.socials);
    expect(fast.data.description).toEqual(before.data.description);
    expect(before.ms).toBeGreaterThanOrEqual(4400);
    expect(fast.ms * 3).toBeLessThan(before.ms);
  });

  it("finds the email a page hydrates after the old floor would have returned", async () => {
    const { data, ms } = await enrichWithClock("spa-hydrate-2600.html", {}, true);
    expect(data.emails).toContain("pedidos@talleresbenidorm.es");
    expect(ms).toBeGreaterThanOrEqual(2600);
  });

  it("keeps the old cost on an engine that cannot answer the wait", async () => {
    const quiet = await enrichWithClock("contact-hydrate-700.html", {}, true);
    const thrown = await enrichWithClock("contact-hydrate-700.html", { engine: "thrower" }, true);
    expect(thrown.data.emails).toEqual(quiet.data.emails);
    expect(quiet.ms).toBeLessThan(1000);
    expect(thrown.ms).toBeGreaterThanOrEqual(3000);
  });

  it("crawls the team pages on top of the contact pages", async () => {
    const full = await enrichWithClock("heartbeat-forever.html");
    const fast = await enrichWithClock("heartbeat-forever.html", {}, true);
    expect(full.data.emails).toContain("quote@studiovetro.co.uk");
    expect(full.data.contactLinks ?? []).toEqual([]);
    expect(full.ms).toBeGreaterThan(fast.ms);
  });

  it("refuses a page that did not answer", async () => {
    const { data, ms } = await enrichWithClock("static-contact.html", { status: 503 });
    expect(data.emails).toEqual([]);
    expect(ms).toBeLessThan(100);
  });
});
