# Architecture

How the app is built and where its data lives. Back to the [README](../README.md).

## 🏗️ Architecture

Three layers, one process boundary, one file format in between (SQLite).

```
┌──────────────────────────── Electron main process ────────────────────────────┐
│  ipc.ts ── the only surface the UI may call (scrape:start / pause / resume /   │
│            results / tiles / summary / export, app:info, proxy health, …)      │
│    │                                                                           │
│    ├─ scraper/engine.ts ─── owns one job's lifecycle: plan → scan → enrich →   │
│    │                        checkpoint → finish, plus pause/resume/cancel      │
│    │   ├─ grid.ts / grid-scan.ts ── circle-clipped tile grid, centre-out       │
│    │   │                          ordering, re-plan one zoom finer, split a   │
│    │   │                          saturated tile into four                     │
│    │   ├─ cell-search.ts / search-job.ts ── one tile → one Maps search,        │
│    │   │                          HTTP-first, browser only when needed        │
│    │   ├─ pipeline.ts / bounded-set.ts ── bounded worker queue: enrichment     │
│    │   │                          runs while scanning continues               │
│    │   ├─ http-enrich.ts / site-extract.ts / website-scraper.ts ── mailto,    │
│    │   │                          text, JSON-LD, Cloudflare-obfuscated emails,│
│    │   │                          contact/team pages, MX check on the domain  │
│    │   ├─ resilience.ts ── classifies every search (ok, empty, consent, 429,  │
│    │   │                  captcha, block, parse, network) and decides retry,  │
│    │   │                  cool-down or job pause                              │
│    │   ├─ browser.ts / identity.ts ── Patchright driving your real Chrome;    │
│    │   │                  one warmed identity (cookies, consent) per exit IP   │
│    │   ├─ kasaro.ts ── one key → sticky-session routes; no proxy list API     │
│    │   └─ proxy.ts ── http/https/socks5 with auth, health-checked per proxy     │
│    │                                                                           │
│    └─ store/ ── better-sqlite3 (synchronous, WAL): jobs.db · scan.db ·        │
│                 reviews.db · telemetry.db                                      │
└───────────────── preload/index.ts: contextBridge, onEvent(channel) ───────────┘

┌──────────────────────────── Renderer (React 18) ──────────────────────────────┐
│  views/  dashboard · map (Leaflet) · jobs · settings                           │
│  components/  scrape-config-panel · live-scan (the board) · grid-overlay ·     │
│               results-dialog · ui/* (Radix primitives)                         │
│  hooks/  TanStack Query for reads, useLiveScan for the pushed event stream     │
└───────────────────────────────────────────────────────────────────────────────┘
```

### Why it is shaped like this

- **The main process does all the work; the renderer is a viewer.** Nothing about scraping, the filesystem or the network is reachable from the page (`contextIsolation: true`, `nodeIntegration: false`). The UI can only call the channels in `ipc.ts` and subscribe to events.
- **SQLite is the job's memory, not the app's.** Every tile result and every lead is written the moment it arrives. Closing the app mid-scan, a power cut, or a crash leaves the job `interrupted`, and Resume continues from the last checkpointed tile — that is why there is no in-memory queue that a restart could lose.
- **Scanning and enrichment are decoupled.** The scanner's job is tile searches; enrichment (visiting each business's website for an email) happens in a bounded worker pool fed by the same pipeline. That is why the first leads show up within seconds rather than after the last tile.
- **Failure is a typed outcome, not an exception.** `resilience.ts` records *why* a tile failed, and the UI paints that reason (the colour of the tile, and the reason line under a paused job). A 429 honours `Retry-After`; repeated blocks pause the job and auto-resume after 20–60 minutes instead of hammering Google.

## 📂 Where your data lives

Everything stays on your machine in `~/.gmaps-scraper/`:

| File | Holds |
|------|-------|
| `jobs.db` | one row per job: name, config (keywords, centre, radius, strategy, proxies), status, failure reason |
| `scan.db` | `tiles` (per-tile status, zoom, size, results, new results, attempts, HTTP code) and `places` (one row per unique lead) |
| `reviews.db` | review history for jobs with *Monitor reviews* on |
| `telemetry.db` | run statistics used by the Dashboard |
| `identities/` | the warmed browser profile per exit IP |
| `location.json` | the folder this machine was pointed at, when it is not this one |

**Open the folder from the app:** Settings → **Data Folder** shows the path it resolved to and has **Open Results Folder** for the `data` subfolder inside it.

**That folder is not fixed.** `src/main/data-location.ts` resolves it once at startup: `GMAPS_DATA_DIR` wins, then the folder named in `~/.gmaps-scraper/location.json`, then `~/.gmaps-scraper` itself. The pointer deliberately stays in the default folder — it must not live inside the data it points at — and the MCP CLI reads the same file, so an agent and the app never open two different databases. A pointed-at folder that cannot be used (unmounted, read-only, inside the app bundle) is skipped with a note the Settings card shows, so a missing drive degrades to the local folder instead of an app that will not start. Every path in `ipc.ts` is derived from this one value; downloaded plugin builds stay under `~/.gmaps-scraper/plugins`, because they belong to the install.

**Move it all to another machine:** Settings → *Create Transfer File* packs these files plus the plugin settings into one `.gmt` you can carry on a stick, and the other machine restores it with *Restore from Transfer File*. The databases are copied with SQLite's online backup, so a scan may keep running while the file is written; the restore merges row by row and never overwrites a job that already exists there. Each unfinished job arrives waiting for a deliberate Resume, and a scan that was still running on the old box is marked `interrupted` with its auto-resume time cleared — nothing starts sending traffic from a new IP on its own. Secrets stay behind: the Kasaro key, the MCP token and exporter tokens are sealed by the writing machine's keychain, so they are removed from the file and the restore asks for them again. Saved proxy pools and each job's own proxy list are plain text inside `jobs.db` and do travel, so treat the file like a password.

---

## ⏱️ How a scan runs

1. **Plan.** Your radius and strategy become a grid. Tiles outside the circle are dropped; the grid is walked centre-outwards, so the most valuable area is covered first if you stop early.
2. **Search a tile.** One Maps request per tile, HTTP-first. The response already carries name, category, phone, website, address, lat/lng, rating, review count, hours, place ID and more — no per-business page load.
3. **Dedupe.** A place already seen in an overlapping tile is not counted again. In the filmed run above, 5,200 raw results became 224 unique leads.
4. **Refine when a tile is saturated.** If a tile returns a full page and the results are genuinely packed inside it, the engine splits it into four finer tiles (or re-plans the area one zoom finer) so nothing hides behind the result cap. That is where the "refine" tiles in the log come from.
5. **Enrich in parallel.** A worker pool visits each business's own website — `mailto:` links, visible text, JSON-LD, Cloudflare-obfuscated addresses, then `/contact` and `/team` — and checks the email domain has MX records. A real browser is launched only for sites that need JavaScript.
6. **Checkpoint continuously.** Tile status and lead rows are written as they happen; the map, the counters and the activity log are driven by those same events.
7. **Finish, or pause honestly.** Completion, cancellation, a rate-limit pause with a countdown, or an `interrupted` job after the app closed — each is a distinct state in the Jobs table with a reason you can read.


## 🛠️ Tech stack

| Layer | Technology |
|-------|------------|
| **Desktop shell** | Electron 33 |
| **Frontend** | React 18, Vite 6, Tailwind CSS 4, Radix UI, TanStack Query |
| **Scraping** | Patchright (patched Playwright) driving Google Chrome; plain HTTP for search and websites |
| **Data parsing** | Cheerio, Zod validation |
| **Storage** | better-sqlite3: jobs, checkpoint (tiles + leads), reviews, telemetry |
| **Map UI** | Leaflet + react-leaflet |
| **Testing** | Vitest |


## 📁 Project structure

```
├ app/                        Electron desktop application
│   ├── src/
│   │   ├── main/
│   │   │   ├── scraper/        engine, grid, cell search, pipeline, enrichment,
│   │   │   │                   browser, identity, proxies, kasaro, resilience,
│   │   │   │                   csv, reviews
│   │   │   ├── store/          SQLite persistence (jobs, scan checkpoint, reviews)
│   │   │   ├── transfer/       one-file move to another machine (bundle writer/
│   │   │   │                   reader, online-backup + row merge, secret stripping)
│   │   │   ├── probe.ts        Block/fingerprint probe CLI
│   │   │   ├── ipc.ts          IPC handlers (renderer ↔ main)
│   │   │   └── updater.ts      Auto-update logic
│   │   ├── preload/            Context bridge
│   │   └── renderer/           React UI (views, components, hooks)
│   ├── electron-builder.yml    Packaging, targets, artifact names, publish config
│   └── scripts/                Build helpers (browser bundling)
├ website/                    Download landing page (GitHub Pages)
├ rust/mapreach/              The same engine as a browserless Rust crate + CLI
│                               (Phase 3 of the rewrite plan: Google over plain
│                               HTTP with a Chrome TLS fingerprint, no Electron)
├ assets/                     README and website images, plus the scan recording
├ docs/                       Reviews, measurements and the Rust/Tauri plan
└ .github/workflows/          CI (checks on every PR), releases, website deploy
```
