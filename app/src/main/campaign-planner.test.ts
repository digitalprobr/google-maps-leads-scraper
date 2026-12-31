import { describe, expect, it } from "vitest";
import {
  MAX_CHUNK_RADIUS_M,
  MIN_CHUNK_RADIUS_M,
  hexRadiusForTargetTiles,
  planChunks,
} from "./campaign-planner";
import { areaToGeoJson, hexRing, parseArea, pointInArea } from "./scraper/geometry";
import { distanceKm, planBaseTiles } from "./scraper/grid";
import { STRATEGIES } from "./scraper/strategy";

const rect = (w: number, s: number, e: number, n: number) =>
  parseArea({
    type: "Polygon",
    coordinates: [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ],
  });

/**
 * Tiles a chunk of circumradius `radiusM` keeps: the ones inside its hexagon,
 * or inside the polygon the chunk carries when one is given. The tile grid sits
 * on the chunk's own centre, as it does in the scan.
 */
function hexTiles(lat: number, lon: number, radiusM: number, zoom: number, area?: unknown): number {
  const hex = parseArea(
    area ?? { type: "Polygon", coordinates: [hexRing(lat, lon, radiusM / 1000)] }
  );
  return planBaseTiles(lat, lon, radiusM, zoom, (tileLat, tileLon) =>
    pointInArea(hex, tileLat, tileLon)
  ).cells.length;
}

describe("hexRadiusForTargetTiles", () => {
  it("finds a hexagon whose tiles make about the wanted number of searches", () => {
    for (const target of [100, 400, 1000]) {
      const r = hexRadiusForTargetTiles(25, 15, target);
      const tiles = hexTiles(25, 0, r, 15);
      expect(tiles).toBeLessThanOrEqual(target);
      expect(tiles).toBeGreaterThan(target * 0.9);
    }
  });
  it("is bigger for a bigger target and stays within the limits", () => {
    expect(hexRadiusForTargetTiles(25, 15, 800)).toBeGreaterThan(
      hexRadiusForTargetTiles(25, 15, 200)
    );
    // Tiny target: about one tile, so a hexagon well under a kilometre.
    const tiny = hexRadiusForTargetTiles(25, 15, 1);
    expect(tiny).toBeGreaterThanOrEqual(MIN_CHUNK_RADIUS_M);
    expect(tiny).toBeLessThan(1000);
    // Huge target: stops where the scan would start enlarging its tiles, never above the maximum.
    const huge = hexRadiusForTargetTiles(25, 15, 1_000_000);
    expect(huge).toBeGreaterThan(14_000);
    expect(huge).toBeLessThanOrEqual(MAX_CHUNK_RADIUS_M);
    expect(planBaseTiles(25, 0, huge, 15).cellSizeKm).toBeCloseTo(0.78, 1);
  });
});

describe("planChunks", () => {
  it("covers an area with chunks of the chosen size and estimates the work", () => {
    const plan = planChunks(rect(46.6, 24.6, 46.9, 24.9), { targetTiles: 300 });
    expect(plan.tooMany).toBe(false);
    expect(plan.chunks.length).toBe(plan.chunkCount);
    expect(plan.chunkCount).toBeGreaterThan(1);
    expect(plan.chunks.every((c) => c.radius_m === plan.radiusM)).toBe(true);
    expect(new Set(plan.chunks.map((c) => c.label)).size).toBe(plan.chunkCount);
    expect(plan.totalTiles).toBeGreaterThan(plan.chunkCount * 100);
    expect(plan.estimatedMinutes).toBeGreaterThan(0);
    expect(plan.areaKm2).toBeGreaterThan(1000);
  });

  it("uses the strategy's zoom: a finer strategy needs more chunks", () => {
    const area = rect(46.6, 24.6, 46.8, 24.8);
    const standard = planChunks(area, { strategy: "standard", targetTiles: 300 });
    const deep = planChunks(area, { strategy: "deep", targetTiles: 300 });
    expect(deep.chunkCount).toBeGreaterThan(standard.chunkCount);
    expect(planChunks(area, { strategy: "nonsense" }).strategy).toBe("standard");
  });

  it("refuses to hand back chunks when there would be too many, and says why", () => {
    const plan = planChunks(rect(40, 20, 50, 30), { targetTiles: 300, maxChunks: 50 });
    expect(plan.tooMany).toBe(true);
    expect(plan.chunks).toEqual([]);
    expect(plan.chunkCount).toBeGreaterThan(50);
    expect(plan.warnings.join(" ")).toMatch(/chunks, more than the 50 allowed/);
  });

  it("warns about a scan that would run for more than a day", () => {
    const plan = planChunks(rect(46, 24, 48, 26), { targetTiles: 1500, maxChunks: 1000 });
    expect(plan.tooMany).toBe(false);
    expect(plan.warnings.join(" ")).toMatch(/more than a day/);
  });

  it("gives a single chunk for a small area", () => {
    const plan = planChunks(rect(46.67, 24.7, 46.69, 24.72), { targetTiles: 400 });
    expect(plan.chunkCount).toBe(1);
  });

  it("gives a single chunk the outline itself, and counts only the tiles inside it", () => {
    const area = rect(46.67, 24.7, 46.69, 24.72);
    const plan = planChunks(area, { targetTiles: 400 });
    expect(plan.chunkCount).toBe(1);
    const chunk = plan.chunks[0]!;
    // No neighbour to share an edge with: a lone chunk owns what the user drew,
    // so its tiles trace the outline instead of a hexagon around it.
    expect(chunk.area).toEqual(areaToGeoJson(area));
    const zoom = STRATEGIES[plan.strategy].zoom;
    expect(hexTiles(chunk.lat, chunk.lon, chunk.radius_m, zoom, chunk.area)).toBe(plan.totalTiles);
  });

  it("gives every chunk the hexagon it owns, inside its circle", () => {
    const plan = planChunks(rect(46.6, 24.6, 46.9, 24.9), { targetTiles: 300 });
    for (const c of plan.chunks) {
      expect(c.area?.type).toBe("MultiPolygon");
      const ring = c.area!.coordinates[0]![0]!;
      expect(ring).toHaveLength(7); // six corners, closed
      for (const [lon, lat] of ring)
        expect(distanceKm(c.lat, c.lon, lat!, lon!)).toBeLessThanOrEqual(c.radius_m / 1000 + 0.01);
      expect(pointInArea(parseArea(c.area), c.lat, c.lon)).toBe(true);
    }
  });

  it("counts the tiles of the hexagon, not those of the circle around it", () => {
    const plan = planChunks(rect(46.6, 24.6, 46.9, 24.9), { targetTiles: 300 });
    const zoom = STRATEGIES[plan.strategy].zoom;
    const circleTiles = plan.chunks.reduce(
      (n, c) => n + planBaseTiles(c.lat, c.lon, c.radius_m, zoom).cells.length,
      0
    );
    expect(plan.totalTiles).toBeLessThan(circleTiles);
  });

  it("adds up exactly the tiles each hexagon keeps", () => {
    const plan = planChunks(rect(46.6, 24.6, 46.9, 24.9), { targetTiles: 300 });
    const zoom = STRATEGIES[plan.strategy].zoom;
    const sum = plan.chunks.reduce((n, c) => n + hexTiles(c.lat, c.lon, c.radius_m, zoom, c.area), 0);
    expect(plan.totalTiles).toBe(sum);
  });
});
