/**
 * Before/after timing for the enrichment waits, in a real browser.
 *
 *   ENRICH_TIMING=1 npx vitest run src/main/scraper/website-scraper.timing.test.ts
 *
 * Skipped without that flag: it needs Chrome and takes about a minute. It serves
 * the same fixture files the offline suite reads, then runs a whole
 * `scrapeWebsiteData` twice per page — once as the code waits now, and once with
 * `waitForFunction` refused, which sends both waits down their "sleep the rest of
 * the ceiling" path and so reproduces the fixed sleeps the old code held. The
 * point of the second column is not only the milliseconds: the extraction has to
 * come back identical, or the speed is not free.
 *
 * The server answers every path with the fixture being tested, so a crawl that
 * follows /contact sees the same page — that keeps the two runs on one document
 * and holds the contact-page visit at one, as the fixtures only ever link once.
 */
import fs from "fs";
import http from "http";
import net from "net";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "patchright";
import { scrapeWebsiteData, type WebsiteData } from "./website-scraper";

const DIR = path.join(__dirname, "__fixtures__/enrich");
const FILES = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith(".html"))
  .sort();

let server: http.Server | null = null;
let origin = "";
let browser: Browser | null = null;
/** Which fixture every path currently resolves to. */
let serving = "";

async function openPage(blockQuietCheck: boolean): Promise<Page> {
  const page = await browser!.newPage();
  if (blockQuietCheck) {
    // Refusing the call is what an engine without it does; both waits then
    // spend the ceiling the old sleeps spent.
    (page as unknown as { waitForFunction: unknown }).waitForFunction = () =>
      Promise.reject(new Error("waitForFunction disabled for the timing run"));
  }
  return page;
}

async function timedScrape(file: string, blockQuietCheck: boolean) {
  const page = await openPage(blockQuietCheck);
  const t0 = Date.now();
  const data = await scrapeWebsiteData(page, `${origin}/${file}`, {});
  const ms = Date.now() - t0;
  await page.close();
  return { ms, data };
}

const sameYield = (a: WebsiteData, b: WebsiteData) =>
  ["emails", "phones", "socials", "description", "people", "phoneType"]
    .map((k) => [
      k,
      JSON.stringify(a[k as keyof WebsiteData]) === JSON.stringify(b[k as keyof WebsiteData]),
    ])
    .filter(([, ok]) => !ok);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = serving || "static-contact.html";
    const full = path.join(DIR, file);
    if (!fs.existsSync(full)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(fs.readFileSync(full));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server!.address() as net.AddressInfo).port}`;
  browser = await chromium
    .launch({ channel: "chrome", headless: true, timeout: 60_000 })
    .catch(() => chromium.launch({ headless: true, timeout: 60_000 }));
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => server?.close(() => r()));
});

describe.skipIf(!process.env.ENRICH_TIMING)("enrichment waits, measured in Chrome", () => {
  it("is faster per lead and finds the same thing", async () => {
    const rows: string[] = [];
    let oldTotal = 0;
    let newTotal = 0;
    for (const file of FILES) {
      serving = file;
      const before = await timedScrape(file, true);
      const after = await timedScrape(file, false);
      oldTotal += before.ms;
      newTotal += after.ms;
      const diff = sameYield(before.data, after.data);
      rows.push(
        `${file.padEnd(24)} fixed-sleeps ${String(before.ms).padStart(5)} ms  ` +
          `waits ${String(after.ms).padStart(5)} ms  saved ${String(before.ms - after.ms).padStart(5)} ms  ` +
          `emails ${after.data.emails.length}  ${diff.length ? `DIFFERS IN ${diff.map((d) => d[0]).join(", ")}` : "same yield"}`
      );
      // Speed bought by reading less is not speed worth having.
      expect(diff, `${file}: extraction changed`).toEqual([]);
    }
    process.stdout.write(
      `\n${rows.join("\n")}\n${"whole file".padEnd(24)} fixed-sleeps ${oldTotal} ms  waits ${newTotal} ms  ` +
        `saved ${oldTotal - newTotal} ms (${((1 - newTotal / oldTotal) * 100).toFixed(0)}%)\n`
    );
    expect(newTotal).toBeLessThan(oldTotal);
  }, 300_000);
});
