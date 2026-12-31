/**
 * IPC contract schemas — runtime validation for all renderer→main messages.
 * Every IPC handler validates its input against these schemas before processing.
 */
import { z } from "zod";

// ─── Scrape ─────────────────────────────────────────────────────────────────

export const ScrapeStartSchema = z.object({
  name: z.string().max(200).default("Untitled Job"),
  keywords: z.string().min(1, "At least one keyword is required").max(10_000),
  lang: z.string().min(2).max(10).default("en"),
  zoom: z.number().int().min(1).max(21).default(15),
  lat: z
    .string()
    .regex(/^-?\d+(\.\d+)?$/, "Invalid latitude")
    .default("0"),
  lon: z
    .string()
    .regex(/^-?\d+(\.\d+)?$/, "Invalid longitude")
    .default("0"),
  depth: z.number().int().min(1).max(100).default(10),
  email: z.boolean().default(true),
  fast_mode: z.boolean().default(false),
  radius: z.number().min(100).max(500_000).default(10_000),
  max_time: z
    .string()
    .regex(/^\d+(m|s|h)$/, "Format: <number><m|s|h>")
    .default("15m"),
  /** Absent means the caller never chose, so Settings' defaults apply; "" means scanned direct. */
  proxies: z.string().max(50_000).optional(),
  delay: z.number().min(0).max(300).default(0),
  strategy: z.enum(["quick", "standard", "detailed", "deep"]).default("standard"),
  monitor_reviews: z.boolean().default(false),
  /** How grid searches are sent: "api" (Playwright request), "page" (fetch in Chromium) or "impit" (Chrome-TLS HTTP, no browser). */
  search_transport: z.enum(["api", "page", "impit"]).optional(),
  /** Visit each place page for owner, review snippets and rating breakdown (slow). */
  place_pages: z.boolean().default(false),
  reviews_after: z.string().optional(),
  reviews_before: z.string().optional(),
  /** The chunk's own polygon (GeoJSON MultiPolygon). Validated by parseArea when the scan starts. */
  chunk_area: z.unknown().optional(),
  /** The outline a trimmed chunk was clipped to (see chunk_area). Validated by parseArea. */
  chunk_clip: z.unknown().optional(),
});

export type ScrapeStartInput = z.infer<typeof ScrapeStartSchema>;

// ─── Campaigns ──────────────────────────────────────────────────────────────

/** A chunk's own polygon (its hexagon), as the planner produces it. */
const GeoJsonMultiPolygonSchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(z.array(z.array(z.number())))),
});

export const CampaignStartSchema = z.object({
  name: z.string().trim().min(1, "Give the campaign a name").max(150),
  keywords: z.array(z.string().max(200)).min(1, "At least one keyword is required").max(50),
  strategy: z.enum(["quick", "standard", "detailed", "deep"]).default("standard"),
  lang: z.string().min(2).max(10).default("en"),
  email: z.boolean().default(true),
  max_minutes: z
    .number()
    .int()
    .min(3)
    .max(24 * 60)
    .default(120),
  chunks: z
    .array(
      z.object({
        label: z.string().max(100),
        lat: z.number(),
        lon: z.number(),
        radius_m: z.number(),
        /** The chunk's own polygon (GeoJSON MultiPolygon), as planned. */
        area: GeoJsonMultiPolygonSchema.optional(),
      })
    )
    .min(1, "A campaign needs at least one chunk")
    .max(200, "A campaign can have at most 200 chunks"),
});

export type CampaignStartInput = z.infer<typeof CampaignStartSchema>;

export const AreaCampaignStartSchema = z.object({
  name: z.string().trim().min(1, "Give the campaign a name").max(150),
  keywords: z.array(z.string().max(200)).min(1, "At least one keyword is required").max(50),
  /** GeoJSON outline; checked in depth by parseArea. */
  area: z.unknown().refine((v) => v !== undefined && v !== null, "Choose an area first"),
  strategy: z.enum(["quick", "standard", "detailed", "deep"]).default("standard"),
  targetTiles: z.number().int().min(20).max(1500).optional(),
  /** Trim every chunk to the outline, so nothing outside it is searched. */
  clipToArea: z.boolean().optional(),
  lang: z.string().min(2).max(10).default("en"),
  email: z.boolean().default(true),
  max_minutes: z
    .number()
    .int()
    .min(3)
    .max(24 * 60)
    .default(120),
});

export type AreaCampaignStartInput = z.infer<typeof AreaCampaignStartSchema>;

export const GroupJobsSchema = z.object({
  jobIds: z.array(z.string().uuid("Invalid job ID")).min(2, "Choose at least two jobs").max(500),
  name: z.string().trim().min(1, "Give the campaign a name").max(150),
});

// ─── Job operations ─────────────────────────────────────────────────────────

export const JobIdSchema = z.string().uuid("Invalid job ID");

/** Renaming after a job or campaign was created, with the limits its name was made under. */
export const RenameJobSchema = z.object({
  id: JobIdSchema,
  name: z.string().trim().min(1, "Give the job a name").max(200),
});

export const CampaignIdSchema = z.string().uuid("Invalid campaign ID");
export const RenameCampaignSchema = z.object({
  id: CampaignIdSchema,
  name: z.string().trim().min(1, "Give the campaign a name").max(150),
});

// ─── Transfer to another machine ────────────────────────────────────────────

/** Only the optional extras are chosen from the page; the paths come from dialogs. */
export const TransferExportSchema = z.object({
  includeResults: z.boolean().default(true),
  includeIdentities: z.boolean().default(false),
});

export type TransferExportInput = z.infer<typeof TransferExportSchema>;

// ─── Data folder ────────────────────────────────────────────────────────────

/**
 * The folder main just handed back from its own open dialog. It still arrives
 * through the renderer, so it is checked as any other input; what the path points
 * at is checked by `checkFolder`.
 */
export const DataDirSchema = z.object({
  dir: z.string().min(1).max(4096),
});

// ─── Duration parsing ───────────────────────────────────────────────────────

export function parseDuration(s: string): number {
  const match = s.match(/^(\d+)(m|s|h)$/);
  if (!match) return 600;
  const val = parseInt(match[1]!, 10);
  switch (match[2]!) {
    case "s":
      return val;
    case "m":
      return val * 60;
    case "h":
      return val * 3600;
    default:
      return 600;
  }
}
