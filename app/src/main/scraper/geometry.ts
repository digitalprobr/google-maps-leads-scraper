/**
 * Area outlines for campaigns: parse GeoJSON, test whether a point is inside,
 * measure how far a point is from the outline, and cover the outline with
 * hexagons (the shape one chunk owns and searches).
 *
 * All maths is exact and offline: no network, no AI. Coordinates follow
 * GeoJSON: [longitude, latitude].
 */
import * as polygonClipping from "polygon-clipping";
import { distanceKm, type BoundingBox, type CellFilter } from "./grid";

const KM_PER_DEGREE_LAT = 111.32;

/** One closed ring of [lon, lat] points (first point repeated at the end). */
export type Ring = Array<[number, number]>;

/** One polygon: an outer ring, then any holes. */
export type Polygon = Ring[];

/** An area is one or more polygons (a province with islands is several). */
export interface Area {
  polygons: Polygon[];
}

const MAX_VERTICES = 400_000;

function isPosition(p: unknown): p is [number, number] {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    typeof p[0] === "number" &&
    typeof p[1] === "number" &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1])
  );
}

function parseRing(raw: unknown, where: string): Ring {
  if (!Array.isArray(raw) || raw.length < 4) throw new Error(`${where}: a ring needs 4+ points`);
  const ring: Ring = [];
  for (const p of raw) {
    if (!isPosition(p)) throw new Error(`${where}: a point is not [longitude, latitude]`);
    const [lon, lat] = p;
    if (lat < -90 || lat > 90) throw new Error(`${where}: latitude ${lat} is out of range`);
    if (lon < -180 || lon > 180) throw new Error(`${where}: longitude ${lon} is out of range`);
    ring.push([lon, lat]);
  }
  const a = ring[0]!;
  const b = ring[ring.length - 1]!;
  if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]); // close it
  return ring;
}

function parsePolygon(coords: unknown, where: string): Polygon {
  if (!Array.isArray(coords) || coords.length === 0) throw new Error(`${where}: empty polygon`);
  return coords.map((r, i) => parseRing(r, `${where} ring ${i + 1}`));
}

function collect(node: unknown, out: Polygon[]): void {
  if (!node || typeof node !== "object") throw new Error("Not a GeoJSON object");
  const g = node as {
    type?: unknown;
    coordinates?: unknown;
    geometry?: unknown;
    features?: unknown;
  };
  switch (g.type) {
    case "Polygon":
      out.push(parsePolygon(g.coordinates, "Polygon"));
      return;
    case "MultiPolygon":
      if (!Array.isArray(g.coordinates)) throw new Error("MultiPolygon: no coordinates");
      g.coordinates.forEach((c, i) => out.push(parsePolygon(c, `MultiPolygon part ${i + 1}`)));
      return;
    case "Feature":
      collect(g.geometry, out);
      return;
    case "FeatureCollection":
      if (!Array.isArray(g.features)) throw new Error("FeatureCollection: no features");
      for (const f of g.features) collect(f, out);
      return;
    case "GeometryCollection":
      if (!Array.isArray((g as { geometries?: unknown }).geometries))
        throw new Error("GeometryCollection: no geometries");
      for (const part of (g as { geometries: unknown[] }).geometries) collect(part, out);
      return;
    default:
      throw new Error(`Only Polygon and MultiPolygon areas are supported (got ${String(g.type)})`);
  }
}

/** Accepts a GeoJSON Polygon, MultiPolygon, Feature or FeatureCollection. */
export function parseArea(input: unknown): Area {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error("The area is not valid JSON");
    }
  }
  const polygons: Polygon[] = [];
  collect(value, polygons);
  if (polygons.length === 0) throw new Error("The area has no polygons");
  const vertices = polygons.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0);
  if (vertices > MAX_VERTICES)
    throw new Error(`The outline has ${vertices} points; simplify it (limit ${MAX_VERTICES})`);
  return { polygons };
}

/** Even-odd ray test against one ring. */
function inRing(ring: Ring, lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(poly: Polygon, lat: number, lon: number): boolean {
  if (!inRing(poly[0]!, lat, lon)) return false;
  for (let h = 1; h < poly.length; h++) if (inRing(poly[h]!, lat, lon)) return false;
  return true;
}

export function pointInArea(area: Area, lat: number, lon: number): boolean {
  return area.polygons.some((p) => inPolygon(p, lat, lon));
}

/**
 * Tile filter for a chunk: a tile belongs to the chunk when its centre lies
 * inside the chunk polygon.
 *
 * Square tiles cannot fill a hexagon, so this rasterises the chunk: the tiles
 * searched trace the hexagon instead of its bounding square (a chunk of 4x4
 * tiles keeps 12, not 16). The old rule — keep every tile whose square touches
 * the hexagon — kept the whole bounding square for coarse chunks and a whole
 * ring of tiles outside the hexagon for big ones (25% of the searches, all of
 * whose results the area test then threw away).
 *
 * Cover stays complete: the search viewport is 600x800 px for a tile of 0.6 of
 * that width, so a tile covers 0.83 tile widths to each side and 1.11 up and
 * down, while the nearest tile centre is at most 0.71 (half a diagonal) away.
 * Every point of the plane is therefore inside some kept tile's viewport.
 *
 * `clip` is the outline a chunk was trimmed to. A hexagon's outer edge is
 * covered by its neighbour chunk; the city limit has no neighbour, so without
 * this a business sitting on the limit can be missed: the nearest tile centre
 * for a point just inside the edge sits outside the polygon. A tile may then
 * hang over the chunk polygon, but only while its centre is still inside the
 * outline — never on ground outside the city.
 */
export function insideAreaTileFilter(area: Area, clip?: Area): CellFilter {
  if (!clip) return (lat, lon) => pointInArea(area, lat, lon);
  return (lat, lon, cellSizeKm) =>
    pointInArea(area, lat, lon) ||
    (pointInArea(clip, lat, lon) && distanceToAreaKm(area, lat, lon) <= (cellSizeKm * Math.SQRT2) / 2);
}

export function areaBounds(area: Area): BoundingBox {
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const poly of area.polygons)
    for (const [lon, lat] of poly[0]!) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
  return { minLat, minLon, maxLat, maxLon };
}

/** Distance in km from a point to a straight segment (local flat approximation). */
function distanceToSegmentKm(
  lat: number,
  lon: number,
  [x1, y1]: [number, number],
  [x2, y2]: [number, number]
): number {
  const cos = Math.cos((lat * Math.PI) / 180);
  const px = lon * KM_PER_DEGREE_LAT * cos;
  const py = lat * KM_PER_DEGREE_LAT;
  const ax = x1 * KM_PER_DEGREE_LAT * cos;
  const ay = y1 * KM_PER_DEGREE_LAT;
  const bx = x2 * KM_PER_DEGREE_LAT * cos;
  const by = y2 * KM_PER_DEGREE_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 0 when the point is inside the area; otherwise the distance to the nearest edge, in km. */
export function distanceToAreaKm(area: Area, lat: number, lon: number): number {
  if (pointInArea(area, lat, lon)) return 0;
  let best = Infinity;
  for (const poly of area.polygons)
    for (const ring of poly)
      for (let i = 1; i < ring.length; i++) {
        const d = distanceToSegmentKm(lat, lon, ring[i - 1]!, ring[i]!);
        if (d < best) best = d;
      }
  return best;
}

/** Ring area in km² (shoelace on a local flat projection). Positive for any winding. */
function ringAreaKm2(ring: Ring, refLat: number): number {
  const cos = Math.cos((refLat * Math.PI) / 180);
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1]!;
    const [x2, y2] = ring[i]!;
    sum += x1 * cos * y2 - x2 * cos * y1;
  }
  return (Math.abs(sum) / 2) * KM_PER_DEGREE_LAT * KM_PER_DEGREE_LAT;
}

/** Approximate area in km² (outer rings minus holes). Fine for planning, not for surveying. */
export function areaSizeKm2(area: Area): number {
  let total = 0;
  for (const poly of area.polygons) {
    const refLat = poly[0]![0]![1];
    total += ringAreaKm2(poly[0]!, refLat);
    for (let h = 1; h < poly.length; h++) total -= ringAreaKm2(poly[h]!, refLat);
  }
  return Math.max(0, total);
}

/** One hexagon cell: the chunk centre and the polygon that chunk owns. */
export interface HexCell {
  lat: number;
  lon: number;
  ring: Ring;
}

/**
 * The hexagon a chunk owns: six corners at `radiusKm` (the circumradius) from
 * the centre, at 30° + 60°·k.
 *
 * Those are the corners of the Voronoi cells of the lattice in
 * `coverWithHexagons` (neighbours √3·R apart, rows 1.5·R apart), so two
 * neighbouring hexagons share a whole edge and every point of the plane belongs
 * to exactly one of them. One hexagon of circumradius R covers 2.598·R², against
 * the 3.142·R² of the circle that used to be drawn on the same lattice point.
 */
export function hexRing(lat: number, lon: number, radiusKm: number): Ring {
  if (!(radiusKm > 0)) throw new Error("Radius must be positive");
  const kmPerDegLon = KM_PER_DEGREE_LAT * Math.max(1e-6, Math.cos((lat * Math.PI) / 180));
  const ring: Ring = [];
  for (let i = 0; i < 6; i++) {
    const angle = ((30 + 60 * i) * Math.PI) / 180;
    ring.push([
      lon + (radiusKm * Math.cos(angle)) / kmPerDegLon,
      lat + (radiusKm * Math.sin(angle)) / KM_PER_DEGREE_LAT,
    ]);
  }
  ring.push([ring[0]![0], ring[0]![1]]); // close it
  return ring;
}

/**
 * Hexagon cells of circumradius `radiusKm` that together cover the whole area.
 *
 * Hexagons sit on the same hexagonal lattice the circle cover used (spacing
 * √3·R, rows 1.5·R apart), so nothing is left out between cells, but each cell
 * is searched as the hexagon it owns instead of a circle that overlaps all six
 * of its neighbours. Only cells that touch the area are kept. Ordered from the
 * middle of the area outwards, so the most central chunks run first.
 */
export function coverWithHexagons(area: Area, radiusKm: number): HexCell[] {
  if (!(radiusKm > 0)) throw new Error("Radius must be positive");
  const b = areaBounds(area);
  const midLat = (b.minLat + b.maxLat) / 2;
  const rowStepDeg = (1.5 * radiusKm) / KM_PER_DEGREE_LAT;
  const cells: HexCell[] = [];

  let row = 0;
  for (
    let lat = b.minLat - rowStepDeg / 2;
    lat <= b.maxLat + rowStepDeg;
    lat += rowStepDeg, row++
  ) {
    const cos = Math.max(1e-6, Math.cos((lat * Math.PI) / 180));
    const colStepDeg = (Math.sqrt(3) * radiusKm) / (KM_PER_DEGREE_LAT * cos);
    const offset = row % 2 === 1 ? colStepDeg / 2 : 0;
    for (
      let lon = b.minLon - colStepDeg / 2 + offset;
      lon <= b.maxLon + colStepDeg;
      lon += colStepDeg
    )
      if (distanceToAreaKm(area, lat, lon) <= radiusKm)
        cells.push({ lat, lon, ring: hexRing(lat, lon, radiusKm) });
  }

  const midLon = (b.minLon + b.maxLon) / 2;
  return cells
    .map((c) => ({ c, d: distanceKm(midLat, midLon, c.lat, c.lon) }))
    .sort((x, y) => x.d - y.d)
    .map(({ c }) => c);
}

/** Reduce the number of points on an outline (Douglas-Peucker) so it is cheap to store and draw. */
export function simplifyArea(area: Area, toleranceKm: number): Area {
  const simplifyRing = (ring: Ring): Ring => {
    if (ring.length <= 5) return ring;
    const keep = new Array<boolean>(ring.length).fill(false);
    keep[0] = keep[ring.length - 1] = true;
    const stack: Array<[number, number]> = [[0, ring.length - 1]];
    while (stack.length > 0) {
      const [a, z] = stack.pop()!;
      let worst = 0;
      let at = -1;
      for (let i = a + 1; i < z; i++) {
        const d = distanceToSegmentKm(ring[i]![1], ring[i]![0], ring[a]!, ring[z]!);
        if (d > worst) {
          worst = d;
          at = i;
        }
      }
      if (at >= 0 && worst > toleranceKm) {
        keep[at] = true;
        stack.push([a, at], [at, z]);
      }
    }
    const out = ring.filter((_, i) => keep[i]);
    return out.length >= 4 ? out : ring;
  };
  return { polygons: area.polygons.map((poly) => poly.map(simplifyRing)) };
}

/**
 * A ring returned by the clipping library, back in the local Area shape
 * ([lon, lat] pairs, closed).
 */
function toRing(raw: ReadonlyArray<readonly number[]>): Ring {
  const ring: Ring = [];
  for (const p of raw) ring.push([p[0]!, p[1]!]);
  const a = ring[0]!;
  const b = ring[ring.length - 1]!;
  if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]); // close it
  return ring;
}

/** Outline simplification for planning and storage (km). Borders stay within about 100 m. */
export const OUTLINE_TOLERANCE_KM = 0.1;

/**
 * Boolean intersection: the ground both areas cover, in the same Area shape
 * (outer rings + holes, possibly several polygons, possibly with holes).
 *
 * Geometry is arbitrary (concave, holes, several pieces), which is why this is
 * a real boolean clip and not Sutherland-Hodgman: that is only exact with a
 * convex clipper and needs its own handling of every hole ring.
 *
 * Throws instead of returning a broken shape when the outlines cannot be
 * clipped: a plan carrying such a polygon would search the wrong ground.
 */
export function intersectAreas(a: Area, b: Area): Area {
  let clipped: polygonClipping.MultiPolygon;
  try {
    clipped = polygonClipping.intersection(
      a.polygons as unknown as polygonClipping.MultiPolygon,
      b.polygons as unknown as polygonClipping.MultiPolygon
    );
  } catch {
    throw new Error("This outline could not be trimmed");
  }
  const polygons: Polygon[] = [];
  for (const poly of clipped) {
    const rings = poly.map(toRing).filter((r) => r.length >= 4);
    if (rings.length > 0) polygons.push(rings);
  }
  return { polygons };
}

/**
 * A shape clipped to an outline: `a` ∩ `by`, simplified so the stored polygon
 * stays small. Returns `{ polygons: [] }` when nothing overlaps, so the caller
 * can drop the piece that would have searched nothing.
 */
export function clipArea(a: Area, by: Area, toleranceKm: number): Area {
  const clipped = intersectAreas(a, by);
  if (clipped.polygons.length === 0) return clipped;
  return simplifyArea(clipped, toleranceKm);
}

/** Back to a GeoJSON MultiPolygon, for storage and for the map. */
export function areaToGeoJson(area: Area): {
  type: "MultiPolygon";
  coordinates: number[][][][];
} {
  return { type: "MultiPolygon", coordinates: area.polygons };
}
