/**
 * Types shared by the preload bridge and the renderer. Types only (no runtime
 * code), so both the preload build and the renderer bundle can import it.
 */

/** Unfinished work. Same shape as main/store/jobs.ts (keep in step). */
export interface JobWorkLeft {
  /** Base tiles never searched to the end. */
  tiles: number;
  /** Keywords the budget ran out on before they were reached. */
  keywords: number;
  /** Leads found but not yet enriched. */
  places: number;
  /** Seconds a base tile took on average this run, once enough tiles allow a pace. */
  paceSec: number | null;
  /** Minutes to search the remaining tiles at that pace. */
  minutes: number | null;
}

export interface JobData {
  keywords: string[];
  lang: string;
  zoom: number;
  lat: string;
  lon: string;
  depth: number;
  email: boolean;
  fast_mode: boolean;
  radius: number;
  max_time: number;
  /** Absent means the job never named any and follows Settings → Proxies; an empty list is an explicit scan direct. */
  proxies?: string[];
  delay: number;
  /** Strategy preset the job was started with (absent for legacy jobs). */
  strategy?: string;
  monitor_reviews?: boolean;
  reviews_after?: string;
  reviews_before?: string;
  /** Why the job failed or paused (e.g. "captcha", "rate-limited", "time-limit"). */
  failure_reason?: string | null;
  /** What was still open at the last pause on the job's own budget. Cleared on a new run. */
  left?: JobWorkLeft | null;
  /** When a blocked job will auto-resume (ISO time). */
  resume_at?: string | null;
  /** Last error message for failed jobs. */
  error?: string;
  place_pages?: boolean;
  search_transport?: "api" | "page" | "impit";
  /** Set on every job that belongs to a campaign (one big area scanned in chunks). */
  campaign_id?: string;
  campaign_name?: string;
  /** This job's chunk of the campaign area. */
  campaign_chunk?: string;
  /** Position of the chunk in the campaign; sets the order they run in. */
  campaign_index?: number;
}

export interface Job {
  id: string;
  name: string;
  date: string;
  status: string;
  data: JobData;
}

export interface JobSummary {
  tilesTotal: number;
  tilesDone: number;
  tilesFailed: number;
  places: number;
  placesDone: number;
  withEmail: number;
  withPhone: number;
}

/** Run Health Summary. Same shape as main/store/health-summary.ts (keep in step). */
export interface HealthSummary {
  tilesTotal: number;
  tilesScanned: number;
  avgResultsPerTile: number;
  leadsTotal: number;
  missingPhonePct: number;
  missingWebsitePct: number;
  duplicatesSkipped: number;
  skippedLeads: number;
  flaggedLeads: number;
  completenessScore: number;
}

export interface TileRow {
  keyword: string;
  tile: number;
  parent: number | null;
  phase: string;
  depth: number;
  lat: number;
  lon: number;
  zoom: number;
  sizeKm: number;
  status: string;
  results: number;
  newResults: number;
  /** Results inside the tile's own footprint (density signal). */
  inTile?: number;
  attempts: number;
  httpStatus: number;
  detail: string | null;
}

export interface ResultsTable {
  columns: string[];
  rows: string[][];
  total: number;
}

/** One saved lead as the live map draws it. Same shape as main/store/scan-store.ts LeadPoint. */
export interface LeadPoint {
  title: string;
  address: string;
  category: string;
  phone: string;
  lat: number;
  lon: number;
  hasEmail: boolean;
  email: string;
}

export interface ScrapeRequest {
  name: string;
  keywords: string;
  lang: string;
  zoom: number;
  lat: string;
  lon: string;
  depth: number;
  email: boolean;
  fast_mode: boolean;
  radius: number;
  max_time: string;
  /** Absent leaves the job following Settings → Proxies (pasted pool or Kasaro); "" scans direct. */
  proxies?: string;
  delay: number;
  strategy: string;
  monitor_reviews: boolean;
  search_transport?: "api" | "page" | "impit";
  place_pages?: boolean;
  reviews_after?: string;
  reviews_before?: string;
}

export interface ProxyHealthInfo {
  total: number;
  healthy: number;
}

export interface SelectorStat {
  selector: string;
  hits: number;
  misses: number;
  last_seen: string;
  /** misses / (hits + misses), 0–1. */
  miss_rate: number;
}

export interface ReviewStats {
  total: number;
  by_status: Record<string, number>;
  by_rating: Record<string, number>;
}

export type ApiEvent =
  | "job:status"
  | "job:completed"
  | "job:cancelled"
  | "job:resume-scheduled"
  | "playwright:installing"
  | "playwright:installed"
  | "scrape:error"
  | "scrape:progress"
  | "scrape:entry"
  | "scrape:grid"
  | "scrape:tile"
  | "scrape:browser"
  | "scrape:pipeline"
  | "scrape:counts"
  | "scrape:log"
  | "proxy:health"
  | "scrape:blocked"
  | "reviews:synced"
  | "updater:status"
  | "plugins:exported"
  | "plugins:export-failed"
  | "plugins:export-progress"
  | "plugins:detector-site"
  | "plugins:install-progress"
  | "transfer:progress"
  | "mcp:status";

// ─── Plugins (mirrors src/main/plugins/types.ts) ───────────────────────────

export type PluginKind = "http-client" | "browser-engine" | "exporter";
export type BrowserRole = "google" | "enrich";

export interface PluginStatus {
  available: boolean;
  reason?: string;
}

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "secret" | "url" | "textarea" | "boolean" | "number";
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: string | number | boolean;
}

export interface PluginInfo {
  id: string;
  kind: PluginKind;
  name: string;
  description: string;
  licence: string;
  homepage?: string;
  platforms: string[];
  status: PluginStatus;
  roles?: BrowserRole[];
  /** Can be downloaded and removed from inside the app. */
  installable?: boolean;
  installSizeHint?: string;
  target?: "file" | "remote";
  fileExtension?: string;
  configFields?: ConfigField[];
}

export type ExporterConfig = Record<string, string | number | boolean | undefined>;

/**
 * A Kasaro key standing in for a pasted pool. `key` comes back as SECRET_MASK
 * once one is saved, and sending that mask back keeps the stored secret.
 */
export interface KasaroSettings {
  enabled: boolean;
  key: string;
  /** "US", "US,GB", "US-IL" or "region:EU"; empty is anywhere. */
  target: string;
  /** Sticky sessions a job gets (1 to 8). */
  sessions: number;
}

export interface PluginSettings {
  googleBrowser: string;
  enrichBrowser: string;
  enrichHttp: string;
  searchTransport: "api" | "page" | "impit";
  /** Proxies used by a job that never named any of its own (campaigns, agent scans). */
  defaultProxies: string[];
  /** A Kasaro key that builds the pool when no proxies were pasted. */
  kasaro: KasaroSettings;
  exporters: Record<string, { config: ExporterConfig; autoOnComplete: boolean }>;
  mcp: { enabled: boolean; port: number; token: string; allowControl: boolean };
  /** How many scans run at the same time (1 to 8); the rest wait in line. */
  maxConcurrentJobs: number;
}

/**
 * What the Kasaro connect found: one request through each session a job built
 * from the saved key would get. The key never crosses to the renderer.
 */
export interface KasaroConnect {
  /** The first session's username, without the key, so it can be shown. */
  example: string;
  sessions: number;
  healthy: number;
  /** Failure counts by reason ("auth", "blocked", "unreachable"). */
  reasons: Record<string, number>;
  /** The gateway's own cause from `Proxy-Status`, when it named one. */
  detail: string;
  slowestMs: number;
}

/**
 * Secret fields come back from getPluginSettings as "••••••••" (or "" when
 * unset); sending the mask back keeps the stored value. Defined as a type
 * because this file is types-only.
 */
export type SecretMask = "••••••••";

/** Payload of the `plugins:install-progress` event. */
export interface InstallProgressEvent {
  id: string;
  /** prepare: resolving the build · download · unpack: verify + extract · done · error. */
  phase: "prepare" | "download" | "unpack" | "done" | "error";
  received: number;
  /** 0 until the size is known. */
  total: number;
  message?: string;
}

export interface ExportResult {
  exported: number;
  location: string;
  errors?: string[];
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  url: string;
  port: number;
  allowControl: boolean;
  error: string | null;
  stdio: { command: string; args: string[]; env: Record<string, string> };
}

export interface DetectorSiteResult {
  id: string;
  name: string;
  url: string;
  verdict: "pass" | "fail" | "unknown" | "error";
  detail: string;
  screenshot?: string;
}

export interface DetectorReport {
  engine: string;
  flavor: string;
  startedAt: string;
  local: Array<{ id: string; ok: boolean; detail: string }>;
  sites: DetectorSiteResult[];
  localOk: boolean;
}

export interface CampaignChunk {
  label: string;
  lat: number;
  lon: number;
  radius_m: number;
  /** The hexagon this chunk owns; absent on campaigns planned before hexagon chunks. */
  area?: GeoJsonOutline;
}

export interface CampaignRequest {
  name: string;
  keywords: string[];
  strategy?: "quick" | "standard" | "detailed" | "deep";
  lang?: string;
  email?: boolean;
  max_minutes?: number;
  chunks: CampaignChunk[];
}

export interface CampaignSummary {
  id: string;
  name: string;
  created: string;
  status: "running" | "paused" | "completed" | "failed" | "cancelled";
  /** Jobs by status, plus the total. */
  jobs: { total: number } & Record<string, number>;
  tilesTotal: number;
  tilesDone: number;
  leads: number;
  withEmail: number;
  withPhone: number;
}

export interface GeoJsonOutline {
  type: "MultiPolygon";
  coordinates: number[][][][];
}

export interface BoundingBoxInfo {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

/** A place's outline found by name, to preview on the map. */
export interface BoundaryCandidate {
  label: string;
  kind: string;
  geojson: GeoJsonOutline;
  bounds: BoundingBoxInfo;
  areaKm2: number;
}

/** The chunks planned for an outline, before anything starts. */
export interface CampaignPlanInfo {
  strategy: string;
  areaKm2: number;
  radiusM: number;
  chunkCount: number;
  /** Empty when the area needs more chunks than allowed (tooMany). */
  chunks: CampaignChunk[];
  tooMany: boolean;
  totalTiles: number;
  estimatedMinutes: number;
  warnings: string[];
  areaGeoJson: GeoJsonOutline;
  bounds: BoundingBoxInfo;
}

export interface AreaCampaignRequest {
  name: string;
  keywords: string[];
  /** A GeoJSON outline (Polygon, MultiPolygon, Feature or FeatureCollection). */
  area: unknown;
  strategy?: "quick" | "standard" | "detailed" | "deep";
  /** Aim for about this many tile searches per chunk. */
  targetTiles?: number;
  /** Trim every chunk to the outline, so nothing outside it is searched. */
  clipToArea?: boolean;
  lang?: string;
  email?: boolean;
  max_minutes?: number;
}

export interface CampaignCoverageInfo {
  tilesPlanned: number;
  tilesFinished: number;
  tilesUnfinished: number;
  /** Full tiles never split finer: businesses may hide there. */
  tilesAtCap: number;
  percentFinished: number;
  complete: boolean;
}

export interface CampaignDetailsInfo {
  summary: CampaignSummary;
  areaGeoJson: GeoJsonOutline | null;
  chunks: Array<{
    jobId: string;
    label: string;
    lat: number;
    lon: number;
    radius_m: number;
    status: string;
    /** The chunk's polygon (hexagon); null on jobs created before hexagon chunks. */
    area: GeoJsonOutline | null;
  }>;
  coverage: CampaignCoverageInfo | null;
}

/** Data-quality numbers of one chunk of a campaign. */
export interface CampaignHealthChunk {
  jobId: string;
  label: string;
  status: string;
  tilesPlanned: number;
  tilesFinished: number;
  leads: number;
  withEmail: number;
  withPhone: number;
  completenessScore: number;
  flaggedLeads: number;
}

/**
 * One campaign's Run Health Summary, merged from its chunks. Same fields as
 * main/store/health-summary.ts, with percentages weighted by the leads they
 * were computed over. Nothing new is stored: it is computed when asked.
 */
export interface CampaignHealth {
  tilesTotal: number;
  tilesScanned: number;
  avgResultsPerTile: number;
  leadsTotal: number;
  missingPhonePct: number;
  missingWebsitePct: number;
  duplicatesSkipped: number;
  skippedLeads: number;
  flaggedLeads: number;
  completenessScore: number;
  chunks: CampaignHealthChunk[];
}

/** Where the Analytics PDF was written, and which campaign it belongs to. */
export interface CampaignReportExport {
  path: string;
  name: string;
}

// ─── Transfer to another machine (mirrors src/main/transfer/service.ts) ─────

export interface TransferProgress {
  phase: "export" | "import";
  /** Which file or table is being handled right now. */
  step: string;
  done: number;
  total: number;
}

export interface TransferCounts {
  jobs: number;
  /** Jobs waiting for a Resume click, which is what arrives on the other machine. */
  resumable: number;
  leads: number;
  tilesDone: number;
  tilesTotal: number;
}

export interface TransferExportSummary {
  file: string;
  bytes: number;
  counts: TransferCounts;
  included: Array<{ name: string; size: number }>;
  /** Keychain-sealed values that stayed on the machine that wrote the file. */
  secretsLeftBehind: string[];
  notes: string[];
}

export interface TransferImportSummary {
  file: string;
  createdWith: string;
  createdAt: string;
  counts: TransferCounts;
  tables: Array<{
    db: string;
    table: string;
    sourceRows: number;
    copied: number;
    skipped: number;
    note?: string;
  }>;
  newJobs: number;
  existingJobs: number;
  resumeReady: number;
  filesWritten: number;
  filesSkipped: number;
  identitiesWritten: number;
  unrecognised: string[];
  settingsRestored: boolean;
  notes: string[];
}

// ─── Which folder holds the data (mirrors src/main/data-location.ts) ────────

export interface DataLocationInfo {
  /** Where the app is working now, which is this folder until it restarts. */
  dir: string;
  /** The built-in folder, which also holds the pointer to any other one. */
  defaultDir: string;
  /** Which rule decided: an environment variable, a recorded choice, or neither. */
  source: "env" | "chosen" | "default";
  /** Why a recorded folder was passed over; null when nothing was overridden. */
  note: string | null;
  /** The databases are opened at startup, so a recorded change waits for that. */
  needsRestart: boolean;
}

export interface DataDirCheck {
  ok: boolean;
  /** What to show when the folder will not do. */
  reason: string;
  /** The built-in folder, so applying it clears the choice instead of redirecting. */
  isDefault: boolean;
}

/** What a folder already holds, so switching is not a surprise. */
export interface DataDirPeek {
  exists: boolean;
  writable: boolean;
  /** Which of the four databases are here. Empty means the folder starts fresh. */
  databases: string[];
  jobs: number;
  /** Jobs in there that are waiting on a Resume click. */
  waiting: number;
  leads: number;
  bytes: number;
  error: string | null;
}

export interface DataDirPick {
  dir: string;
  check: DataDirCheck;
  peek: DataDirPeek;
  /** Scans running right now, which a restart would pause. */
  running: number;
}

export interface DataDirApplied {
  /** The folder the app will use once it restarts. */
  dir: string;
  /** True when the built-in folder was chosen, which clears the recorded one. */
  cleared: boolean;
}

/** The API the preload script exposes as `window.api`. */
export interface ApiInterface {
  /** Group existing jobs into one campaign (nothing is started or stopped). */
  groupJobs(jobIds: string[], name: string): Promise<{ campaignId: string; count: number }>;
  /** Take the jobs out of a campaign; the jobs and their leads are kept. Returns how many. */
  ungroupCampaign(id: string): Promise<number>;
  searchBoundary(query: string): Promise<BoundaryCandidate[]>;
  planCampaign(
    area: unknown,
    opts?: { strategy?: string; targetTiles?: number; clipToArea?: boolean }
  ): Promise<CampaignPlanInfo>;
  createCampaignFromArea(
    req: AreaCampaignRequest
  ): Promise<{ campaignId: string; jobs: Job[]; plan: CampaignPlanInfo }>;
  getCampaignDetails(id: string): Promise<CampaignDetailsInfo | null>;
  /** Data-quality numbers of the whole campaign, merged from its chunks. */
  getCampaignHealth(id: string): Promise<CampaignHealth | null>;
  /** Writes the campaign's Analytics report as a PDF; null if the save dialog was cancelled. */
  exportCampaignPdf(id: string): Promise<CampaignReportExport | null>;
  /** Asks where to save; null when cancelled. */
  exportCampaign(id: string): Promise<{
    path: string;
    count: number;
    duplicatesRemoved: number;
    outsideArea: number;
  } | null>;
  /** Asks where to save GeoJSON; null when cancelled. */
  exportCampaignGeoJson(id: string): Promise<{
    path: string;
    count: number;
    skipped: number;
    duplicatesRemoved: number;
    outsideArea: number;
  } | null>;
  startScrape(req: ScrapeRequest): Promise<Job>;
  createCampaign(req: CampaignRequest): Promise<{ campaignId: string; jobs: Job[] }>;
  listCampaigns(): Promise<CampaignSummary[]>;
  /** Each returns how many chunks it acted on. */
  pauseCampaign(id: string): Promise<number>;
  resumeCampaign(id: string): Promise<number>;
  cancelCampaign(id: string): Promise<number>;
  /** Rename a campaign; its chunks carry the name, so they all follow. Returns how many. */
  renameCampaign(id: string, name: string): Promise<number>;
  /** Delete a campaign with its chunks, their leads and checkpoints. Returns how many jobs. */
  deleteCampaign(id: string): Promise<number>;
  getJobs(): Promise<Job[]>;
  deleteJob(id: string): Promise<void>;
  /** Rename a job after it ran; its scan settings stay as they were. Returns the saved name. */
  renameJob(id: string, name: string): Promise<string>;
  cancelJob(id: string): Promise<void>;
  pauseJob(id: string): Promise<void>;
  resumeJob(id: string): Promise<void>;
  getJobSummary(id: string): Promise<JobSummary | null>;
  getJobHealth(id: string): Promise<HealthSummary | null>;
  getJobTiles(id: string): Promise<TileRow[]>;
  /** A past job's saved leads as map pins (capped), so opening it shows its points. */
  getJobMarkers(id: string): Promise<LeadPoint[]>;
  getResults(id: string, page?: { limit?: number; offset?: number }): Promise<ResultsTable>;
  exportResults(id: string): Promise<string>;
  checkPlaywrightInstalled(): Promise<boolean>;
  installPlaywright(): Promise<void>;
  openDataFolder(): Promise<void>;
  getAppInfo(): Promise<Record<string, string>>;
  getSelectorHealth(): Promise<SelectorStat[]>;
  getReviewStats(placeRef?: string): Promise<ReviewStats>;
  checkForUpdate(): Promise<{ triggered: boolean }>;
  installUpdate(): Promise<void>;
  /** Open the download page of a release (or the latest) in the browser. */
  openReleasePage(version?: string): Promise<void>;
  listPlugins(): Promise<PluginInfo[]>;
  getPluginSettings(): Promise<PluginSettings>;
  savePluginSettings(patch: Partial<PluginSettings>): Promise<PluginSettings>;
  /** Send one request through each session the saved key would build. */
  connectKasaro(): Promise<KasaroConnect>;
  /** Export a job with a plugin; null when the user cancelled the save dialog. */
  exportWith(jobId: string, exporterId: string): Promise<ExportResult | null>;
  runDetectors(): Promise<DetectorReport>;
  /** Download an installable plugin; resolves once it is ready to use. */
  installPlugin(id: string): Promise<void>;
  uninstallPlugin(id: string): Promise<void>;
  getMcpStatus(): Promise<McpStatus>;
  getMcpToken(): Promise<string>;
  regenerateMcpToken(): Promise<McpStatus>;
  /**
   * Write one file holding jobs, checkpoints, results and settings, so a scan
   * paused here can be resumed on another computer. Asks where; null on cancel.
   */
  exportTransfer(opts?: {
    includeResults?: boolean;
    includeIdentities?: boolean;
  }): Promise<TransferExportSummary | null>;
  /** Restore a chosen transfer file: merges, and never overwrites what is here. */
  importTransfer(): Promise<TransferImportSummary | null>;
  /**
   * The folder the app keeps its databases in, and what decided it: a recorded
   * choice in Settings, `GMAPS_DATA_DIR`, or the built-in one.
   */
  getDataLocation(): Promise<DataLocationInfo>;
  /** Asks for a folder and reports what is in it. Changes nothing; null on cancel. */
  pickDataDir(): Promise<DataDirPick | null>;
  /** Record the choice, which the app starts using on its next launch. Choosing the
   * built-in folder clears the recorded one. */
  applyDataDir(dir: string): Promise<DataDirApplied>;
  /** Relaunch, because the databases are opened once at startup. */
  restartApp(): Promise<void>;
  onEvent(event: ApiEvent, callback: (...args: unknown[]) => void): () => void;
}
