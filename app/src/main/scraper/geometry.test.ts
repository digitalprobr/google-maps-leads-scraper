import { describe, expect, it } from "vitest";
import {
  areaBounds,
  areaSizeKm2,
  clipArea,
  coverWithHexagons,
  distanceToAreaKm,
  hexRing,
  intersectAreas,
  OUTLINE_TOLERANCE_KM,
  parseArea,
  pointInArea,
  simplifyArea,
  type Area,
} from "./geometry";

/** A lon/lat rectangle as a GeoJSON polygon. */
const rect = (w: number, s: number, e: number, n: number) => ({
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

describe("parseArea", () => {
  it("reads Polygon, MultiPolygon, Feature and FeatureCollection", () => {
    const p = rect(0, 0, 1, 1);
    expect(parseArea(p).polygons).toHaveLength(1);
    expect(
      parseArea({ type: "MultiPolygon", coordinates: [p.coordinates, p.coordinates] }).polygons
    ).toHaveLength(2);
    expect(parseArea({ type: "Feature", geometry: p, properties: {} }).polygons).toHaveLength(1);
    expect(
      parseArea({ type: "FeatureCollection", features: [{ type: "Feature", geometry: p }] })
        .polygons
    ).toHaveLength(1);
  });

  it("accepts a JSON string", () => {
    expect(parseArea(JSON.stringify(rect(0, 0, 1, 1))).polygons).toHaveLength(1);
  });

  it("closes a ring that is left open", () => {
    const open = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      ],
    };
    const ring = parseArea(open).polygons[0]![0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it("rejects what is not an area", () => {
    expect(() => parseArea("{nope")).toThrow(/valid JSON/);
    expect(() => parseArea({ type: "Point", coordinates: [0, 0] })).toThrow(
      /Polygon and MultiPolygon/
    );
    expect(() => parseArea(null)).toThrow(/GeoJSON/);
    expect(() => parseArea({ type: "Polygon", coordinates: [] })).toThrow(/empty/);
    expect(() =>
      parseArea({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      })
    ).toThrow(/4\+ points/);
    expect(() => parseArea(rect(0, 95, 1, 99))).toThrow(/latitude/);
    expect(() => parseArea(rect(190, 0, 195, 1))).toThrow(/longitude/);
    expect(() => parseArea({ type: "FeatureCollection", features: [] })).toThrow(/no polygons/);
  });
});

describe("pointInArea", () => {
  const donut = parseArea({
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [4, 4],
        [6, 4],
        [6, 6],
        [4, 6],
        [4, 4],
      ],
    ],
  });
  it("is true inside, false outside, and false inside a hole", () => {
    expect(pointInArea(donut, 2, 2)).toBe(true);
    expect(pointInArea(donut, 5, 5)).toBe(false);
    expect(pointInArea(donut, 20, 20)).toBe(false);
  });
});

describe("distanceToAreaKm", () => {
  const square = parseArea(rect(0, 0, 1, 1));
  it("is 0 inside and grows outside", () => {
    expect(distanceToAreaKm(square, 0.5, 0.5)).toBe(0);
    const d = distanceToAreaKm(square, 0.5, 1.1); // 0.1° east of the edge, at 0.5°N
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(12.5);
  });
});

describe("areaSizeKm2 and areaBounds", () => {
  it("measures a small square near the equator", () => {
    const sq = parseArea(rect(0, 0, 0.1, 0.1));
    expect(areaSizeKm2(sq)).toBeGreaterThan(120);
    expect(areaSizeKm2(sq)).toBeLessThan(128);
    expect(areaBounds(sq)).toEqual({ minLat: 0, maxLat: 0.1, minLon: 0, maxLon: 0.1 });
  });
  it("subtracts holes", () => {
    const whole = parseArea(rect(0, 0, 1, 1));
    const holed = parseArea({
      type: "Polygon",
      coordinates: [
        rect(0, 0, 1, 1).coordinates[0],
        [
          [0.25, 0.25],
          [0.75, 0.25],
          [0.75, 0.75],
          [0.25, 0.75],
          [0.25, 0.25],
        ],
      ],
    });
    expect(areaSizeKm2(holed)).toBeLessThan(areaSizeKm2(whole) * 0.8);
  });
});

describe("hexRing", () => {
  // At the equator a degree of latitude and of longitude are the same distance.
  const R = 5;
  const ring = hexRing(0, 0, R);
  const corners = ring.slice(0, 6);
  const area = parseArea({ type: "Polygon", coordinates: [ring] });
  const same = (p: number[], q: number[]) =>
    Math.abs(p[0]! - q[0]!) < 1e-9 && Math.abs(p[1]! - q[1]!) < 1e-9;

  it("is a closed hexagon with its corners at the circumradius", () => {
    expect(ring).toHaveLength(7);
    expect(ring[6]).toEqual(ring[0]);
    for (const [lon, lat] of corners)
      expect(Math.hypot(lon! * 111.32, lat! * 111.32)).toBeCloseTo(R, 3);
  });

  it("covers 2.598 R² - a hexagon, not the 3.142 R² of the circle on it", () => {
    expect(areaSizeKm2(area)).toBeCloseTo(2.598 * R * R, 0);
  });

  it("shares a whole edge with its neighbour and never overlaps it", () => {
    const stepDeg = (Math.sqrt(3) * R) / 111.32; // next cell on the same row
    const other = hexRing(0, stepDeg, R);
    const shared = corners.filter((p) => other.slice(0, 6).some((q) => same(p, q)));
    expect(shared).toHaveLength(2); // the two corners of one edge
    // Neither centre falls inside the other hexagon: the cells only touch.
    expect(pointInArea(area, 0, stepDeg)).toBe(false);
    expect(
      pointInArea(parseArea({ type: "Polygon", coordinates: [other] }), 0, 0)
    ).toBe(false);
  });

  it("holds a point at 0.99 R, and not one at 1.01 R, towards a corner", () => {
    const a = (30 * Math.PI) / 180;
    const at = (f: number) =>
      pointInArea(area, (R * f * Math.sin(a)) / 111.32, (R * f * Math.cos(a)) / 111.32);
    expect(at(0.99)).toBe(true);
    expect(at(1.01)).toBe(false);
  });

  it("rejects a radius that is not positive", () => {
    expect(() => hexRing(0, 0, 0)).toThrow();
  });
});

describe("coverWithHexagons", () => {
  it("covers every point of the area with no gaps", () => {
    const area = parseArea(rect(46.5, 24.5, 47.0, 25.0));
    const cells = coverWithHexagons(area, 8);
    expect(cells.length).toBeGreaterThan(5);
    const hexes = cells.map((c) => parseArea({ type: "Polygon", coordinates: [c.ring] }));
    for (let lat = 24.5; lat <= 25.0; lat += 0.02)
      for (let lon = 46.5; lon <= 47.0; lon += 0.02) {
        const nearest = Math.min(...hexes.map((h) => distanceToAreaKm(h, lat, lon)));
        // Only the seam rounding of the lattice: metres, not kilometres.
        expect(nearest).toBeLessThan(0.05);
      }
  });

  it("keeps only hexagons that touch the area, centre-out", () => {
    const area = parseArea(rect(0, 0, 0.2, 0.2));
    const cells = coverWithHexagons(area, 5);
    for (const c of cells) expect(distanceToAreaKm(area, c.lat, c.lon)).toBeLessThanOrEqual(5);
    const mid = { lat: 0.1, lon: 0.1 };
    const d = (c: { lat: number; lon: number }) => Math.hypot(c.lat - mid.lat, c.lon - mid.lon);
    expect(d(cells[0]!)).toBeLessThanOrEqual(d(cells[cells.length - 1]!));
  });

  it("needs fewer hexagons when they are bigger, and never zero for a real area", () => {
    const area = parseArea(rect(46.5, 24.5, 47.0, 25.0));
    expect(coverWithHexagons(area, 4).length).toBeGreaterThan(coverWithHexagons(area, 12).length);
    expect(coverWithHexagons(area, 50).length).toBeGreaterThan(0);
  });

  it("rejects a radius that is not positive", () => {
    expect(() => coverWithHexagons(parseArea(rect(0, 0, 1, 1)), 0)).toThrow();
  });
});

describe("simplifyArea", () => {
  it("drops points that barely change the outline and keeps the corners", () => {
    const wiggly = parseArea({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [0.25, 0.00001],
          [0.5, 0],
          [0.75, 0.00001],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    });
    const out = simplifyArea(wiggly, 0.1);
    expect(out.polygons[0]![0]!.length).toBeLessThan(wiggly.polygons[0]![0]!.length);
    expect(pointInArea(out, 0.5, 0.5)).toBe(true);
  });
});

describe("clipArea / intersectAreas", () => {
  it("keeps the shared ground: half of a square cut through the middle", () => {
    const whole = parseArea(rect(0, 0, 1, 1));
    const half = parseArea(rect(0, 0, 0.5, 1));
    const clipped = clipArea(whole, half, 0.01);
    expect(clipped.polygons).toHaveLength(1);
    expect(areaSizeKm2(clipped)).toBeCloseTo(areaSizeKm2(half), 1);
  });

  it("leaves a hexagon that sits fully inside the outline alone", () => {
    const hex: Area = { polygons: [[hexRing(25, 55, 1)]] };
    const outline = parseArea(rect(53, 23, 57, 27));
    const clipped = clipArea(hex, outline, OUTLINE_TOLERANCE_KM);
    expect(clipped.polygons).toHaveLength(1);
    expect(areaSizeKm2(clipped)).toBeCloseTo(areaSizeKm2(hex), 1);
    for (const [lon, lat] of hex.polygons[0]![0]!) {
      expect(distanceToAreaKm(clipped, lat, lon)).toBeLessThan(0.01);
    }
  });

  it("returns nothing when the two do not overlap", () => {
    const clipped = clipArea(parseArea(rect(0, 0, 1, 1)), parseArea(rect(5, 5, 6, 6)), 0.01);
    expect(clipped.polygons).toEqual([]);
  });

  it("keeps a hole in the outline as a hole", () => {
    const outline = parseArea({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
        [
          [0.5, 0.5],
          [1.5, 0.5],
          [1.5, 1.5],
          [0.5, 1.5],
          [0.5, 0.5],
        ],
      ],
    });
    const clipped = clipArea(parseArea(rect(0, 0, 2, 2)), outline, 0.01);
    expect(clipped.polygons).toHaveLength(1);
    expect(clipped.polygons[0]).toHaveLength(2);
    expect(pointInArea(clipped, 1, 1)).toBe(false);
    expect(pointInArea(clipped, 0.25, 0.25)).toBe(true);
  });

  it("returns two pieces when the outline enters a cell twice", () => {
    const twin = parseArea({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0.2, 0.2],
            [0.8, 0.2],
            [0.8, 1.8],
            [0.2, 1.8],
            [0.2, 0.2],
          ],
        ],
        [
          [
            [1.2, 0.2],
            [1.8, 0.2],
            [1.8, 1.8],
            [1.2, 1.8],
            [1.2, 0.2],
          ],
        ],
      ],
    });
    const clipped = clipArea(parseArea(rect(0, 0, 2, 2)), twin, 0.01);
    expect(clipped.polygons).toHaveLength(2);
  });

  it("refuses an outline it cannot read instead of returning a broken shape", () => {
    const broken: Area = { polygons: [[[[NaN, 0], [1, 0], [1, 1], [0, 0]]]] };
    expect(() => intersectAreas(parseArea(rect(0, 0, 1, 1)), broken)).toThrow(/could not be trimmed/);
  });
});

describe("clipArea", () => {
  const sq = (w: number, s: number, e: number, n: number) => parseArea(rect(w, s, e, n));

  it("keeps only the ground both areas cover", () => {
    const half = clipArea(sq(0, 0, 1, 1), sq(0, 0, 0.5, 1), 0.1);
    expect(half.polygons).toHaveLength(1);
    expect(areaSizeKm2(half) / areaSizeKm2(sq(0, 0, 0.5, 1))).toBeCloseTo(1, 2);
  });

  it("leaves a hexagon that lies inside the outline unchanged", () => {
    const hexagon = parseArea({ type: "Polygon", coordinates: [hexRing(24.7, 46.7, 1)] });
    const outline = sq(46.6, 24.6, 46.8, 24.8);
    const out = clipArea(hexagon, outline, 0.1);
    expect(out.polygons).toHaveLength(1);
    expect(areaSizeKm2(out) / areaSizeKm2(hexagon)).toBeCloseTo(1, 2);
    expect(pointInArea(out, 24.7, 46.7)).toBe(true);
  });

  it("returns nothing when the hexagon and the outline do not touch", () => {
    const hexagon = parseArea({ type: "Polygon", coordinates: [hexRing(24.7, 46.7, 1)] });
    expect(clipArea(hexagon, sq(47.5, 25.5, 47.6, 25.6), 0.1).polygons).toEqual([]);
  });

  it("keeps a hole in the outline as a hole", () => {
    const withHole = parseArea({
      type: "Polygon",
      coordinates: [
        [
          [46.6, 24.6],
          [46.9, 24.6],
          [46.9, 24.9],
          [46.6, 24.9],
          [46.6, 24.6],
        ],
        [
          [46.7, 24.7],
          [46.8, 24.7],
          [46.8, 24.8],
          [46.7, 24.8],
          [46.7, 24.7],
        ],
      ],
    });
    const out = clipArea(sq(46.5, 24.5, 47.0, 25.0), withHole, 0.1);
    expect(out.polygons).toHaveLength(1);
    expect(out.polygons[0]).toHaveLength(2);
    expect(pointInArea(out, 24.65, 46.65)).toBe(true); // outside the hole
    expect(pointInArea(out, 24.75, 46.75)).toBe(false); // inside it
  });

  it("returns one polygon per piece when the outline enters a cell twice", () => {
    const outline = parseArea({
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
        [
          [
            [2, 0],
            [3, 0],
            [3, 1],
            [2, 1],
            [2, 0],
          ],
        ],
      ],
    });
    const out = clipArea(sq(0, 0, 3, 1), outline, 0.1);
    expect(out.polygons).toHaveLength(2);
  });

  it("throws instead of returning a broken polygon", () => {
    const broken: Area = {
      polygons: [
        [
          [
            [NaN, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [NaN, 0],
          ],
        ],
      ],
    };
    expect(() => clipArea(broken, sq(0, 0, 1, 1), 0.1)).toThrow(/could not be trimmed/);
  });
});
