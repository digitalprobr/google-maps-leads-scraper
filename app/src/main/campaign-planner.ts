/**
 * Split a large area into hexagonal chunks, each small enough for one scan.
 *
 * Every chunk of a multi-chunk campaign owns one hexagon of a hex lattice (see
 * coverWithHexagons): the hexagons tile the plane, so neighbouring chunks share
 * an edge and never search the same ground. An area small enough for a single
 * chunk owns its own outline instead: with no neighbour there is no edge to
 * share, and the tiles then trace the outline the user drew. The chunk size is
 * chosen from the number of tile searches it will make: the planner uses the
 * same tile planner as the scan itself, so the estimate matches what will run.
 * No AI, no network.
 */
import type { CampaignChunk } from "./campaign-service";
import {
  areaBounds,
  areaSizeKm2,
  areaToGeoJson,
  clipArea,
  coverWithHexagons,
  hexRing,
  insideAreaTileFilter,
  OUTLINE_TOLERANCE_KM,
  type Area,
} from "./scraper/geometry";
import { cellSizeKmForZoom, distanceKm, planBaseTiles, type CellFilter } from "./scraper/grid";
import { isStrategy, STRATEGIES, type Strategy } from "./scraper/strategy";

export const DEFAULT_TARGET_TILES = 400;
export const MIN_CHUNK_RADIUS_M = 500;
export const MAX_CHUNK_RADIUS_M = 50_000;
/** Stop planning past this many chunks: nobody wants to run more. */
const PLAN_LIMIT = 5000;
/**
 * Seconds per tile search, from a measured run (52 searches in 106 s with
 * email lookups running alongside). A rough guide only: Google may slow a
 * big scan down.
 */
export const SECONDS_PER_TILE = 2;

export interface PlanOptions {
  strategy?: string;
  /** Aim for about this many tile searches per chunk (default 400). */
  targetTiles?: number;
  /** The most chunks one campaign may have. */
  maxChunks?: number;
  /**
   * Trim every chunk to the area outline: each chunk becomes hexagon ∩ outline
   * and a chunk left with nothing is dropped. No-op for a lone chunk, which
   * already owns the outline.
   */
  clipToArea?: boolean;
}

export interface ChunkPlan {
  strategy: Strategy;
  areaKm2: number;
  radiusM: number;
  /** Chunks needed to cover the area, even if that is more than allowed. */
  chunkCount: number;
  /** The chunks, or an empty list when there are more than `maxChunks`. */
  chunks: CampaignChunk[];
  /** True when the area needs more chunks than allowed. */
  tooMany: boolean;
  /** Tile searches in total (before any refinement of busy tiles). */
  totalTiles: number;
  /** How long the base tile searches would take one scan after another. */
  estimatedMinutes: number;
  warnings: string[];
}

/** Inscribed radius of a hexagon, as a fraction of its circumradius. */
const HEXAGON_APOTHEM = Math.sqrt(3) / 2;

/** One hexagon as an Area, so the tile planner can test tiles against it. */
function hexArea(lat: number, lon: number, radiusKm: number): Area {
  return { polygons: [[hexRing(lat, lon, radiusKm)]] };
}

/**
 * Keeps a tile when its centre lies inside the chunk polygon: the chunk's tile
 * raster. `clip` is the outline of a trimmed chunk, which lets a border tile
 * hang over the polygon while its centre stays inside the outline.
 */
function hexFilter(hex: Area, clip?: Area): CellFilter {
  return insideAreaTileFilter(hex, clip);
}

/**
 * Tiles a chunk of `radiusM` around (lat, lon) would search. The tile grid has
 * to be built at the same longitude as the polygon it is tested against: with a
 * grid at longitude 0 every tile falls thousands of kilometres from a real
 * chunk's polygon and the count comes back 0.
 */
function tileCount(
  lat: number,
  lon: number,
  zoom: number,
  radiusM: number,
  keep?: CellFilter
): number {
  return planBaseTiles(lat, lon, radiusM, zoom, keep).cells.length;
}

/**
 * A scan caps its base tiles (MAX_BASE_CELLS) by making the tiles bigger, which
 * spreads the searches thin. A campaign chunk should stay below that cap so
 * every tile keeps its natural, overlapping size.
 */
function isUncapped(lat: number, zoom: number, radiusM: number, keep?: CellFilter): boolean {
  const plan = planBaseTiles(lat, 0, radiusM, zoom, keep);
  return plan.cellSizeKm <= cellSizeKmForZoom(lat, plan.gridZoom) * 1.0001;
}

/**
 * The biggest hexagon circumradius (m) whose hexagon makes at most
 * `targetTiles` tile searches at this latitude, without hitting the scan's tile
 * cap. The hexagon is the shape the chunk searches, so this is the real cost of
 * a chunk, not the cost of a circle that overlaps its neighbours.
 */
export function hexRadiusForTargetTiles(lat: number, zoom: number, targetTiles: number): number {
  const fits = (r: number) => {
    const keep = hexFilter(hexArea(lat, 0, r / 1000));
    return tileCount(lat, 0, zoom, r, keep) <= targetTiles && isUncapped(lat, zoom, r, keep);
  };
  if (fits(MAX_CHUNK_RADIUS_M)) return MAX_CHUNK_RADIUS_M;
  if (!fits(MIN_CHUNK_RADIUS_M)) return MIN_CHUNK_RADIUS_M;
  let lo = MIN_CHUNK_RADIUS_M;
  let hi = MAX_CHUNK_RADIUS_M;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  let r = Math.floor(lo);
  while (r > MIN_CHUNK_RADIUS_M && !fits(r)) r -= 1;
  return r;
}

export function planChunks(area: Area, opts: PlanOptions = {}): ChunkPlan {
  const strategy: Strategy = isStrategy(opts.strategy) ? opts.strategy : "standard";
  const zoom = STRATEGIES[strategy].zoom;
  const target = Math.max(20, Math.floor(opts.targetTiles ?? DEFAULT_TARGET_TILES));
  const maxChunks = opts.maxChunks ?? 200;

  const b = areaBounds(area);
  const midLat = (b.minLat + b.maxLat) / 2;
  const radiusM = hexRadiusForTargetTiles(midLat, zoom, target);
  const areaKm2 = areaSizeKm2(area);

  // A small area fits in one chunk: use one, sized to the area, instead of
  // several that only touch at their edges. A hexagon of circumradius R holds a
  // disc of radius R·√3/2, so that inscribed radius is what must cover `reach`.
  const midLon = (b.minLon + b.maxLon) / 2;
  let reach = 0;
  for (const poly of area.polygons)
    for (const [lon, lat] of poly[0]!)
      reach = Math.max(reach, distanceKm(midLat, midLon, lat, lon));
  const oneHexagonM = Math.ceil((reach * 1000 * 1.02) / HEXAGON_APOTHEM);
  const single = oneHexagonM <= radiusM;
  const chunkRadiusM = single
    ? Math.min(radiusM, Math.max(MIN_CHUNK_RADIUS_M, oneHexagonM))
    : radiusM;

  const centres = single
    ? [{ lat: midLat, lon: midLon }]
    : coverWithHexagons(area, radiusM / 1000).map((c) => ({ lat: c.lat, lon: c.lon }));
  const tooMany = centres.length > maxChunks;
  const counted = centres.length > PLAN_LIMIT ? centres.slice(0, PLAN_LIMIT) : centres;
  // Round the centre first: the polygon that is stored and the one the scan
  // searches have to be the same. A lone chunk has no neighbour to share an
  // edge with, so it owns the outline itself: its tiles then trace what the
  // user drew (a circle gives a circle of tiles) instead of a bigger hexagon
  // around it that spends searches on ground nobody asked for.
  // Trimming replaces each chunk's hexagon with hexagon ∩ outline, so nothing
  // outside the city limit is searched. A chunk left with no ground is dropped:
  // the labels below are then issued as Chunk 1..N with no gap. A lone chunk
  // already owns the outline, so the flag is a no-op there.
  const clip = opts.clipToArea === true && !single ? area : undefined;
  const shapes = counted
    .map((c) => {
      const lat = Number(c.lat.toFixed(6));
      const lon = Number(c.lon.toFixed(6));
      if (single) return { lat, lon, hex: area, trimmed: false };
      const hex = hexArea(lat, lon, chunkRadiusM / 1000);
      if (!clip) return { lat, lon, hex, trimmed: false };
      const clipped = clipArea(hex, clip, OUTLINE_TOLERANCE_KM);
      return clipped.polygons.length === 0 ? null : { lat, lon, hex: clipped, trimmed: true };
    })
    .filter((s): s is { lat: number; lon: number; hex: Area; trimmed: boolean } => s !== null);
  const totalTiles = shapes.reduce(
    (n, s) => n + tileCount(s.lat, s.lon, zoom, chunkRadiusM, hexFilter(s.hex, clip)),
    0
  );

  const warnings: string[] = [];
  if (tooMany)
    warnings.push(
      `This area needs ${centres.length > PLAN_LIMIT ? `more than ${PLAN_LIMIT}` : centres.length} chunks, more than the ${maxChunks} allowed. Choose a smaller area (a city or a district), or run it as several campaigns.`
    );
  else if (totalTiles * SECONDS_PER_TILE > 24 * 3600)
    warnings.push(
      "This would take more than a day of scanning, and Google may slow or block a scan that long. Consider a smaller area."
    );
  if (centres.length === 0) warnings.push("No chunk touches this area.");
  else if (counted.length > 0 && shapes.length === 0)
    warnings.push(
      "Trimmed to the outline, nothing is left to search: the chunk grid does not overlap the area. Choose a smaller area, or plan it untrimmed."
    );

  return {
    strategy,
    areaKm2,
    radiusM: chunkRadiusM,
    chunkCount: tooMany ? centres.length : shapes.length,
    chunks: tooMany
      ? []
      : shapes.map((s, i) => ({
          label: `Chunk ${i + 1}`,
          lat: s.lat,
          lon: s.lon,
          radius_m: chunkRadiusM,
          // The polygon this chunk owns: the scan keeps only the tiles and the
          // places inside it.
          area: areaToGeoJson(s.hex),
          // True when `area` is the hexagon clipped to the outline; the scan
          // then reads the outline from the job to cover the city limit.
          ...(s.trimmed ? { trimmed: true } : {}),
        })),
    tooMany,
    totalTiles,
    estimatedMinutes: Math.round((totalTiles * SECONDS_PER_TILE) / 60),
    warnings,
  };
}
