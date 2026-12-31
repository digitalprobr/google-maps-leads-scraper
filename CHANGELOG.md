# 📜 Changelog

All notable changes to "Google Maps Leads Scraper" will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [2.11.1] - 2026-12-31

### Changed
- **OpenSearch takes one paste.** The exporter's address field is now the **Service URI** exactly as the cluster's console hands it out — `https://elastic:pw@search-leads.us-east-1.es.amazonaws.com:443` — so the separate Username and Password boxes are gone: the user and password inside the URI are read out of it and sent as Basic auth, percent-encoding and all, while the request itself travels without credentials in its URL. An address with no credentials still goes out unauthenticated for a cluster whose access policy already allows this machine, and the API key field is untouched. Because that string holds a password, the field is now a secret like the others: sealed with your OS keychain, shown as dots, and left behind when a transfer file goes to another computer.

## [2.11.0] - 2026-12-31

### Added
- **Leads into an OpenSearch cluster.** Settings → Plugins → **OpenSearch** takes the cluster URL, the index to write, and either a username and password or an API key as the Authorization header — a cluster whose access policy already allows this machine needs no credential at all. Export sends the leads as `_bulk` documents, one per business, keyed by its Google Place ID, so pressing Export again updates the documents instead of filling the index with a second copy of the city. Each document carries the same compact lead the webhook and Sheets exporters send, plus the job it came from and a `location` point; an index that does not exist yet is created with that field mapped as a geo_point, so distance search and the Dashboards map work on the first export. What the cluster refuses comes back named rather than counted as written: the export reports the documents that landed and warns with the first refusal, such as `400 mapper_parsing_exception`.

## [2.10.0] - 2026-12-31

### Changed
- **Settings opens as four tabs.** It was one long scroll of ten peer cards, so the proxy setup that decides whether a job gets blocked sat under six cards of theme and updater noise. **General** holds Appearance, Browser, Avoiding blocks and Software Updates; **Proxies** holds the Kasaro key and the pool you paste; **Plugins** holds engines, exporters, AI agents, the bot-detector check, installed plugins and Scraper Health; **Data** holds the data folder and the transfer file. Same settings, same saves, one click from the top instead of a scroll.
- **Kasaro is one click.** Paste the key and press **Connect**: that saves it, switches it on, and sends one request through every sticky session a job would build from it. The enable switch is gone — Connect switches it on, and **Turn off** beside Reconnect switches it back — while Target and Sessions fold into a collapsed **Target and session count** panel, because four sessions to any exit Kasaro has is a working default and most keys want exactly that. Changing the target or the count clears the previous `connected 4/4` badge, which tested a route that no longer exists, and a probe where nothing gets through says so in the summary line instead of still claiming the sessions are in use.

## [2.9.2] - 2026-12-30

### Fixed
- **The `thumbnail` column carries the photo.** CSV exports had the header but an empty cell on every row, because the place-photo lookup only knew where the full place page keeps it — a search result leaves that spot null, and normal scraping reads search results. Each business's own photo is now read from the search result, falling back to the place-page location, so job exports and campaign exports both fill the column. Reported by @digitalprobr in #67.

## [2.9.1] - 2026-12-30

### Fixed
- **Resume resumes.** Quitting or crashing the app while it saved a browser identity could leave that cookie file half-written — a few bytes, or nothing at all. Playwright parses the file every time it opens a context, so from then on every keyword of every job on that exit failed within a second of starting: Resume looked like it did nothing, and the job went straight back to `paused` with its work still queued. An unusable identity file is now discarded before a job starts, so that exit simply begins cold and rebuilds its cookies, and saves go to a side file that is renamed into place, so an interrupted save leaves the previous cookies intact instead of breaking the next run. Deleting the broken file by hand (the `identities` folder next to your data folder) is the workaround for a build before this one.

## [2.9.0] - 2026-12-30

### Added
- **The data folder is yours to pick.** Settings → **Data Folder** shows where the jobs, checkpoints, leads and settings live, and lets you point them at another folder — an SSD, a drive you carry, a share both computers can see. Choosing one records a pointer in `~/.gmaps-scraper/location.json` and the app opens that folder after a restart; it copies nothing. Before you commit, the card says what is already inside (`12 jobs, 3 waiting to resume, 1,240 leads, 18 MB`), warns that running scans will be paused, and reminds you that a transfer file is what carries work across. An unusable folder is refused with a reason — your home folder itself, the top of a drive, a read-only or missing path, or a folder inside the app that an update would replace — and a pointer left aimed at an unmounted drive falls back to the built-in folder and says so instead of failing to start. `GMAPS_DATA_DIR` still overrules both, and the MCP command-line helper reads the same pointer, so an agent and the app look at one database instead of two. Downloaded plugin builds stay in `~/.gmaps-scraper/plugins`: they belong to the install, not to your leads.

## [2.8.0] - 2026-12-30

### Added
- **One file to another machine, and the scans carry on there.** Settings has a **Move to Another Machine** card. _Create Transfer File_ writes every job, its tile-by-tile checkpoint, its leads and result CSVs, the campaigns and the plugin settings into one `.gmt` file through the save dialog — USB stick, AirDrop or a cloud folder all carry it. The databases are copied with SQLite's online backup, so a scan may keep running while the file is written. On the other computer, _Restore from Transfer File_ merges the file in and never overwrites what is already there, and every unfinished job is waiting in Jobs: a scan the old machine left running arrives as `interrupted` with its auto-resume time dropped, so nothing starts scraping from a new IP just because a file was opened. Press Resume and the checkpoint says what is left — tiles already searched are not paid for twice and the CSV keeps appending where it stopped. Secrets are the one thing that cannot follow: the Kasaro key, the MCP token and exporter tokens are sealed by the machine that wrote them, so they are stripped on the way out and the restore tells you to paste them again. **Result files** is on by default; **Browser identities** (the warm Google cookie jars per exit) is off by default because whoever holds the file then holds those sessions. Note that saved proxy pools and each job's own proxy list do travel with the file, credentials included — treat it like a password.

## [2.7.0] - 2026-12-30

### Added
- **A Kasaro key instead of a pasted pool.** Settings → Proxies takes one Kasaro proxy key, an optional target (`US`, `US,GB`, `US-IL` or `region:EU`) and how many sessions a job gets (1–8). Any job that never names proxies — campaign chunks, scans an agent starts, and a New Scan box you did not type in — runs on that many sticky sessions built from the key, and a resumed job lands back on the same exits. Kasaro has no API that hands out a proxy list, so nothing is fetched: the app turns the key into routes the moment a job starts, and each route is health-checked like a pasted proxy. The key lives in the OS keychain, comes back to the screen as dots, and is never written into a job or its checkpoints.
- **New Scan says which pool the job will use.** A proxy box you left alone now follows Settings → Proxies instead of quietly scanning direct, and the panel names what that means — "4 Kasaro sessions in US" or "12 saved proxies". Untick it, or type in the box, and the job runs on exactly what you wrote; an empty box you typed into still scans that one job direct.
- **Website enrichment has pages to time itself against.** `src/main/scraper/__fixtures__/enrich/` holds seven saved pages — one readable at first paint, two that hydrate at 1.2 s and 2.6 s, one that never stops ticking, one that reveals a block by class, one that fills a form late, one that never shows anything — each driven by the same inline script in a browser and by the test harness offline. `website-scraper.test.ts` times the waits against them with no browser at all; `website-scraper.timing.test.ts` repeats the whole crawl in Chrome under `ENRICH_TIMING=1` and fails if the faster run finds anything different.

### Changed
- **Website enrichment waits for the contact details instead of for the clock.** A lead whose site needed a browser used to pay a flat 3 s on the homepage, 1.5 s on every contact page and 1 s on every team page, no matter what the page was doing. The contact waits now end the moment an email or phone is on screen (with a 500 ms floor, so a script landing just after first paint is still seen), and the team-page wait ends when the document stops changing — a block revealed by a class flip counts as change. The same ceilings still bound them, so a page that shows nothing ever costs exactly what it cost before, and an engine that cannot answer the check keeps the old sleeps. Measured in Chrome over these seven pages, one whole crawl went from 27.8 s to 12.2 s with the emails, phones, socials, description and people coming back identical. That saving belongs to leads that reach the browser: plain HTTP reads most static sites first, and fast mode skips the browser pass.
- **The Kasaro check connects instead of testing one route.** Settings → Proxies has a **Connect** button: it saves the key, target and session count on the screen, then sends one request through every sticky session a job built from them would get, and reports `connected 4/4`, the failure reasons (`auth`, `blocked`, `unreachable`), the gateway's own cause when it refuses (`key_revoked`, `spend_limit_reached`, `no_exit_available`), the slowest latency and the username it used — never the key. The probe runs under its own session names, so it cannot hold a session a real job needs. One connect working is not a claim that every exit stays unflagged: a job still checks its own sessions when it starts, and Google's own rate limits still apply.

## [2.6.0] - 2026-12-29

### Added
- **Quick lead popup & improved map pin precision.** Clicking any lead pin on the map now opens a compact popup with its name, category, address, coordinates, email and phone; hover and click targeting snap to the nearest pin within 14 px.
- **A default proxy pool in Settings.** Settings → Proxies now holds one list that any job follows when it never names proxies of its own: campaign chunks and scans an agent starts take it, and New Scan opens prefilled with it so you can see — or clear — what a job will actually use. Clearing the box in a job still scans that one job direct.
- **A paused job says what is still left.** When a job stops on its Max time, the live board and the Jobs list now show the tiles still to search, the leads waiting to be enriched and any keywords never reached, plus how long the rest needs at the pace that run kept — for example "Max job time reached. 18 tiles to search, 41 leads to enrich — about 10m more at 33s per tile." So the next Max time comes from the last run instead of a guess. A job that stops with work still queued for another reason is labelled for that reason rather than as a time-limit pause.

### Fixed
- **Show on map focuses the job area reliably.** Moved `fitBounds` inside `<MapContainer>` so it waits for the Leaflet map instance to initialize instead of staying centered on Dubai, uses full tile footprints with lead/config fallbacks, hides the New Scrape pin/circle overlays while inspecting a job, and adds a Back button on the collapsed rail.

## [2.5.0] - 2026-12-24

### Added
- **GeoJSON export** — Built-in RFC 7946 (`WGS 84`) GeoJSON exporter for jobs, campaigns, auto-export and MCP, with **Export GeoJSON** buttons in New Scrape, Jobs and Campaigns. Leads without valid coordinates are omitted from GeoJSON output.
- **Run Health Summary** — A data-quality report for any job: missing phones and websites, duplicates, unfinished leads and a completeness score. Shown in the data health panel in the Jobs view.
- **Rename a job or a campaign** — A pencil on any row in the Jobs list renames it after it ran. A campaign carries its name on every chunk, so the Jobs list and the Campaigns view change together and the chunk labels stay. What a job was scanned with, and its leads, are never touched.
- **Delete a campaign in one click** — Deleting a campaign now removes its chunks, their leads and their checkpoints together, instead of one job at a time. A chunk that is still working is stopped first. **Ungroup** still keeps the jobs.

### Fixed
- **Show on map shows the job.** Opening a job from Jobs centered on nothing and drew no pins: the leads saved in its checkpoint were never loaded, and the settings form stayed open across the map. Opening a job now draws its saved leads (up to the same 5,000 pins a live run shows), fits the map to the area it scanned, and folds the settings away into a rail with buttons to open them again or start a new scan.
- **Resuming a job shows its settings.** Opening or resuming a job from Jobs left the New Scan form empty (with the default Dubai centre). The form now fills with what the job was started with: name, keywords, centre, radius, strategy, language and the rest.
- **macOS updates.** Checking for updates on a Mac downloaded the new version and then failed with "did not pass validation: code has no resources". The builds are not code-signed, and macOS refuses to install an unsigned update. The app now says a new version is available and opens its download page, so you replace the app yourself.

## [2.4.1] - 2026-12-01

### Added
- **Group jobs as a campaign** — Tick jobs in the Jobs list and group them into a campaign (shown, paused, resumed and exported together); Ungroup takes them apart again. Nothing is started or stopped, and the jobs and leads are kept

### Notes
- Early test builds of 2.4.0 were installed from before Campaigns and the "Scans at once" setting existed, so the updater saw nothing newer. If you cannot see **Campaigns** in the sidebar, install 2.4.1.

## [2.4.0] - 2026-11-29

### Added
- **Campaigns** — Scan a whole city as a group of scans: find a place by name (or load a GeoJSON outline), see how it will be split before anything starts, follow every chunk on one map, and export one de-duplicated CSV. Also available to AI agents (`plan_campaign`, `start_campaign`, `campaign_coverage`, `export_campaign`)
- **Scans at once** — A limit on how many scans run together (default 1); the rest wait in line (Settings → Plugins)
- **100% local extraction** — No APIs, no AI services, no monthly payments
- **macOS build** — Intel (x64) and Apple Silicon (arm64) distributions
- **Tile-by-tile extraction** — Deterministic grid-based approach
- **SQLite checkpoint & resume** — Crash recovery, pause/resume support
- **Adaptive grid** — Circle-clipped, centre-out tiles; auto-refine saturated tiles
- **30+ data points per lead** — Business info, contact, location, ratings, reviews, hours, media, metadata
- **4 extraction strategies** — Quick, Standard, Detailed, Deep (zoom/scroll depth trade-offs)
- **Live tile map** — Real-time status colors, result counts, HTTP codes, activity log
- **Streaming pipeline** — Leads enriched by parallel workers while scanning continues
- **HTTP-first website enrichment** — Emails from mailto, text, JSON-LD, Cloudflare-protected addresses; MX record validation
- **Resilience engine** — 429 handling with Retry-After, consent auto-accept, repeated block pause (20-60 min), browser crash recovery
- **Real browser fingerprint** — Uses installed Google Chrome through Patchright; user agent matches exactly
- **Persistent sessions** — One warmed browser identity per exit IP, reused across keywords and jobs
- **Clear failure reasons** — Every search classified and logged per tile
- **Smart blocking response** — Automatic handling of rate limits, CAPTCHAs, consent walls
- **Proxies support** — http/https/socks5 with auth; website checks go direct
- **Chrome-TLS HTTP (`impit`)** — Optional search transport with Chrome's own TLS/HTTP/2 fingerprint
- **Bot-detector check** — Settings → Plugins runs fingerprint test pages; weekly CI catches regressions
- **MCP plugin system** — Swappable pieces with licence and platform declarations
- **AI agents (MCP)** — App serves MCP on `127.0.0.1` with token; agents can find/filter leads, export, start/pause/stop scans
- **Cross-platform** — Windows (x64), macOS (Intel + Apple Silicon), Linux (AppImage)
- **Interactive map** — Pick centre by clicking, drag marker, see coverage in Leaflet
- **Dark / light theme** — System-aware toggle, applied to map marks
- **Auto-update** — Built-in updater checks GitHub Releases
- **30+ CSV export columns** — The business, contact, location, reputation, hours, ordering & media, identity
- **Improved deduplication** — 5,200 raw results → 224 unique leads (96% duplicate reduction)
- **Enhanced tile math** — 2.5 km at 25.2°N → 36 tiles; 12 km at 26.3°N → 812 tiles
- **New scanner UI** — Apple HIG colourway, hairline borders, rounded controls, system type tags
- **4 scan recording videos** — Tile-by-tile extraction with live counters
- **Block probe CLI** — `npm run probe` for testing connections, fingerprints, transports
- ** improved README** — SEO/GEO/AMD metadata, star history badge, contributing guide, code of conduct
- **Updated website** — Enhanced SEO metadata, social cards, trending elements
- **New branding** — From MapReach to Google Maps Leads Scraper

### Changed
- **Renamed** from MapReach to Google Maps Leads Scraper
- **Updated license** — MIT, © 2026 Abdul Aziz
- **Improved deduplication algorithm** — More accurate across overlapping tiles
- **Enhanced resilience** — Better 429 handling, consent wall acceptance
- **Refined tile math** — Updated estimator for cost planning on website
- **Updated tech stack badges** — Electron 33, React 18, Vite 6, Tailwind 4, Patchright, SQLite

### Fixed
- **Crash recovery** — Jobs properly saved to SQLite on interrupt
- **Resume from last tile** — Interrupted jobs continue from last checkpoint
- **Tile splitting** — Saturated tiles correctly split into four finer tiles
- **Email extraction** — Improved JSON-LD and Cloudflare-obfuscated address parsing
- **Proxy health checks** — Auth, blocked, unreachable reasons properly reported
- **Browser fingerprint** — User agent matches installed Chrome exactly
- **MCP token handling** — Token expiry and refresh improved

---

## [2.3.0] - 2026-05-20

### Added
- **MapReach branding** — Original release name
- **Basic tile extraction** — 36 tiles for 2.5 km radius, Standard strategy
- **Lead deduplication** — Basic duplicate detection across overlapping tiles
- **CSV export** — Column selection for exported leads
- **Simple dashboard** — Job counts, lead totals
- **Basic resilience** — 429 status handling
- **Browser integration** — Uses installed Google Chrome

### Changed
- Initial release setup

---

## Unreleased

- **Pending PRs** — See [open pull requests](https://github.com/userisaziz/google-maps-leads-scraper/pulls)
- **Upcoming features** — Check [roadmap](https://github.com/userisaziz/google-maps-leads-scraper/blob/main/docs/ROADMAP.md) (if exists)

---