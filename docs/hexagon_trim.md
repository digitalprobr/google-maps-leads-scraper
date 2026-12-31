# Hexagon chunks and the Trim tool

Two stages, each one shippable on its own:

1. **Hexagon chunks** - a chunk stops being a circle and becomes one hexagon cell of a hex lattice. Neighbouring chunks share an edge instead of overlapping, and a tile belongs to one chunk only.
2. **Trim tool** - one button and a confirm dialog: every chunk is clipped to the city outline, so nothing outside the city limit is searched.

No database migration in either stage. Both add optional JSON fields (`jobs.data.chunk_area`) that older rows simply do not have, so existing campaigns keep running exactly as they do today.

---

## 1. What the code does today

| Fact | Where |
| --- | --- |
| A chunk is a circle only: `{ label, lat, lon, radius_m }` | `app/src/main/campaign-planner.ts:131-136` |
| Chunk centres come from a hex lattice, but each chunk is drawn and searched as a **circle** | `app/src/main/scraper/geometry.ts:216-245` (`coverWithCircles`) |
| Tiles are clipped to the circle only - the polygon is never consulted | `app/src/main/scraper/grid.ts:175-189` (`clipAndOrderCells`), `grid.ts:208-218` (`planBaseTiles`) |
| Results are filtered by distance to the circle centre | `app/src/main/scraper/grid-scan.ts:238` + `app/src/main/scraper/entry.ts:274` |
| The campaign outline is used only **after** the searches, to throw leads away | `app/src/main/campaign-service.ts:331` (`mergedLeads`) |
| The tile estimate counts the whole circle, so the "4.0 h" preview is wrong | `app/src/main/campaign-planner.ts:111` |
| Chunk fields are sent to a job as `lat`, `lon`, `radius` | `app/src/main/campaign-service.ts:219-221` |
| The engine builds the scanner from `data.radius` | `app/src/main/scraper/engine.ts:358-364`, `engine.ts:574-580` |
| The map draws one `<Circle>` per chunk | `app/src/renderer/views/campaigns-view.tsx:114-125` |

Why circles are expensive, in numbers:

- The lattice has nearest-neighbour spacing `sqrt(3)*R`, so one lattice cell is a hexagon of area `(3*sqrt(3)/2)*R^2 = 2.598*R^2`.
- The circle drawn on that cell has area `pi*R^2 = 3.142*R^2`.
- Circles therefore search **21% more area per cell** than the hexagon that actually owns the cell, and every shared border is searched twice.

---

## 2. Target model

A chunk becomes:

```ts
interface CampaignChunk {
  label: string;
  lat: number;      // hexagon centre
  lon: number;
  radius_m: number; // hexagon circumradius - drives the tile grid (see below)
  area?: GeoJsonMultiPolygon; // the region this chunk really searches
}
```

- `lat/lon/radius_m` stay: the tile grid is generated inside that bounding circle, which is exactly the hexagon's bounding circle (`hexagon is a subset of circle(R)`). No new bbox code, and old jobs without `area` keep the circle behaviour.
- `area` is the source of truth for what is searched:
  - **Stage 1**: the full hexagon ring (6 vertices).
  - **Stage 2**: hexagon intersect city outline.

One rule for every consumer: **a tile counts only when it is inside the chunk's `area`**; a result counts only when it is inside the same polygon. Because `area is a subset of circle(R)`, the existing radius test can stay as a cheap first pass.

---

## 3. Stage 1 - Hexagon chunks

### 3.1 `app/src/main/scraper/geometry.ts` (pure geometry, no dependencies)

Add:

```ts
/** One hexagon cell on the same lattice coverWithCircles already uses. */
export function hexRing(lat: number, lon: number, radiusKm: number): Ring;
export interface HexCell { lat: number; lon: number; ring: Ring }
/** Hexagon cells covering the area (same lattice, same centre-out order). */
export function coverWithHexagons(area: Area, radiusKm: number): HexCell[];
```

- `hexRing`: 6 vertices at angles `30 + 60k` degrees, x scaled by `1/cos(lat)`. Those are the Voronoi corners of the existing lattice (rows `1.5*R` apart, alternating `sqrt(3)*R/2` offset), so adjacent cells share an edge and no point falls between them.
- `coverWithHexagons`: the loop of `coverWithCircles` (geometry.ts:216-245), keeping a cell when `distanceToAreaKm(area, lat, lon) <= radiusKm`, sorted centre-outwards.
- Delete `coverWithCircles` (its only caller is `campaign-planner.ts:108`) and move `geometry.test.ts:147-185` to hexagons.

### 3.2 `app/src/main/scraper/grid.ts` (tile filter, no new import)

`geometry.ts` already imports `grid.ts`, so `grid.ts` must not import `geometry.ts` back. Pass a predicate instead:

```ts
export type CellFilter = (lat: number, lon: number, cellSizeKm: number) => boolean;
export function planBaseTiles(lat, lon, radiusM, zoom, keep?: CellFilter): TilePlan;
export function densityReplan(..., keep?: CellFilter): TilePlan | null;
```

- `clipAndOrderCells(cells, centerLat, centerLon, radiusM, cellSizeKm, keep?)`: after the circle clip, keep a cell only when `keep(cell.lat, cell.lon, cellSizeKm)`.
- `planBaseTiles` and `densityReplan` forward `keep`.
- No `keep` passed -> byte-for-byte today's behaviour (single scans, map preview: `grid-overlay.tsx:25` unchanged).

### 3.3 `app/src/main/scraper/grid-scan.ts` (scan honours the polygon)

- `GridScanOptions` gains `area?: Area`.
- Build the filter once:
  `const keep = area ? (lat, lon, size) => distanceToAreaKm(area, lat, lon) <= (size * Math.SQRT2) / 2 : undefined;`
  (a tile is kept when its footprint can touch the chunk polygon).
- Pass `keep` to `planBaseTiles` (line 182) and `densityReplan` (line 354).
- Result filter (line 238): keep `filterAndSortWithinRadius` for ordering, then drop entries outside the polygon:
  `o.area ? pointInArea(o.area, e.latitude, e.longitude)`.
  Invariant that makes this safe: hexagon subset of circle(R) -> no legitimate entry is lost by the radius test.

### 3.4 `app/src/main/campaign-planner.ts`

- `coverWithCircles` -> `coverWithHexagons`.
- `radiusForTargetTiles` -> `hexRadiusForTargetTiles(lat, zoom, targetTiles)`: binary search on the hexagon circumradius in `[MIN_CHUNK_RADIUS_M, MAX_CHUNK_RADIUS_M]` so that the tiles **inside one hexagon** stay `<= targetTiles` and uncapped (`isUncapped`, line 60). Tile count = `planBaseTiles(lat, 0, R, zoom, hexKeep).cells.length`.
- Each chunk carries `area` = the hexagon ring as `{ type: "MultiPolygon", coordinates: [[ring]] }`.
- `totalTiles` (line 111) uses `planBaseTiles(c.lat, c.lon, R, zoom, hexKeep)` -> the ETA in the form becomes the real one.
- Single-chunk rule (line 99-108): keep it, with the hexagon's inscribed radius: use one chunk when `reach * 1.02 <= R * Math.sqrt(3) / 2` (0.866 R).
- `ChunkPlan.radiusM` stays and means the hexagon circumradius, so the existing copy in the form ("18 chunks of 8.7 km") keeps working.

### 3.5 Wiring: store, schema, service, IPC, types

| File | Change |
| --- | --- |
| `app/src/main/store/jobs.ts:23-29` | `JobData.chunk_area?: unknown` (GeoJSON MultiPolygon) |
| `app/src/main/schemas.ts:9-25` | `ScrapeStartSchema`: `chunk_area: z.unknown().optional()` (without it Zod strips the field) |
| `app/src/main/schemas.ts:47-71` | `CampaignStartSchema`: each chunk gets `area: z.unknown().optional()` |
| `app/src/main/campaign-service.ts:32-38` | `CampaignChunk.area?: ReturnType<typeof areaToGeoJson>` |
| `app/src/main/campaign-service.ts:207-232` | pass `chunk_area: chunk.area` in the job request |
| `app/src/main/campaign-service.ts:299-306` | `details()` returns `area` per chunk |
| `app/src/main/scraper/engine.ts:358-364, 574-580` | read `data.chunk_area`, `parseArea` it (log and ignore on parse error), pass as `area` to `GridScanner` |
| `app/src/preload/api-types.ts:335-401` | `CampaignChunk.area?: GeoJsonOutline` |

Validation stays as is (`campaign-service.ts:164-182`): `radius_m` is still between 100 m and 50 km.

### 3.6 Renderer

`app/src/renderer/views/campaigns-view.tsx`:

- `MapChunk` (line 81) gains `area?: object`.
- Chunk drawing (lines 114-125): `<GeoJSON data={c.area}>` when `area` is present, `<Circle>` otherwise (old campaigns, grouped jobs).
- Labels stay on the chunk centre marker.
- Nothing else changes: the outline overlay (line 106) is already a `<GeoJSON>`.

### 3.7 Stage 1 tests

- `geometry.test.ts`: two neighbouring hexagons share one edge (two common vertices) and their interiors do not overlap; a hexagon has area `2.5983 R^2`; a point 0.99 R from the centre at 30 degrees is inside, a point at 1.01 R is outside; `coverWithHexagons` covers a rectangle with no gap at the lattice seams.
- `campaign-planner.test.ts`: chunk count for a rectangle is `>=` the circle count for the same tile budget; every chunk polygon's vertices are inside its circle; `totalTiles` equals the sum of tiles after clipping.
- `cell-search.test.ts`: `planBaseTiles(..., keep)` with a keep that rejects a corner returns fewer cells and keeps centre-out order.
- A `grid-scan` test: an entry inside the circle but outside the hexagon is dropped.

---

## 4. Stage 2 - Trim tool

Stage 1 clips a chunk to its hexagon, but a hexagon that touches the city still overhangs it: the corner cells of a rectangle, the sea inside Chicago's outline. Stage 2 removes the overhang.

### 4.1 Dependency

`npm install polygon-clipping` (MIT, pure JS, no native build). Needed for the boolean intersection `hexagon ∩ outline`; Sutherland-Hodgman is convex-only and produces wrong rings for real outlines. Runtime dependency of the main process only.

### 4.2 `app/src/main/scraper/geometry.ts`

```ts
/** Boolean intersection, back into the existing Area shape (outer rings + holes). */
export function intersectAreas(a: Area, b: Area): Area;
/** Intersect, simplify to OUTLINE_TOLERANCE_KM and drop empty pieces. */
export function clipArea(a: Area, by: Area, toleranceKm: number): Area;
```

`clipArea` returns an empty `Area` (`polygons: []`) when there is nothing left, so the planner can drop the chunk.

### 4.3 Planner and service

- `PlanOptions.clipToArea?: boolean` (`campaign-planner.ts:26-32`).
- In `planChunks`: when `clipToArea`, chunk polygon = `clipArea(hexagon, area, 0.1)`; skip the chunk when the result is empty; `totalTiles` is counted on the clipped polygon.
- `AreaCampaignStartSchema` (`schemas.ts:74-91`): `clipToArea: z.boolean().optional()`.
- `CampaignService.planFor` (`campaign-service.ts:251-255`) forwards the flag; `createFromArea` (line 264) passes it through so the started campaign matches the preview.
- `app/src/main/ipc.ts` `campaign:plan` (line 393) and `campaign:createFromArea` (`ipc.ts:397`) forward it; `api-types.ts:552-558` adds the field.

### 4.4 The button and the confirm dialog

In the plan card of `campaigns-view.tsx` (around line 600, under "18 chunks of 8.7 km"):

1. Button **"Trim to city limit"**, enabled when an outline exists and the plan is not trimmed yet.
2. On click, call `planCampaign(area, { strategy, targetTiles, clipToArea: true })` (no job is created) and open the existing `ui/dialog`:

   ```
   Trim to the city limit?

   Only the area inside Delfinopolis, Minas Gerais will be searched.
   Chunks   18 -> 14
   Tiles    7169 -> 5900
   Time     4.0 h -> 3.3 h

   [ Cancel ]  [ Trim and use ]
   ```

3. **Trim and use** replaces the plan state with the trimmed one, redraws the map (clipped hexagons, some chunks gone) and sets `clipToArea = true`, which is what "Start campaign" then sends.
4. **Undo trim** restores the untrimmed plan (same call with `clipToArea: false`).

Nothing is trimmed silently: the numbers are on screen before the user accepts, and they are the real numbers because the planner counts the clipped polygon.

### 4.5 Stage 2 tests

- `geometry.test.ts`: `clipArea(square, halfSquare)` has half the area; a hexagon fully inside the outline is returned unchanged; a hexagon fully outside returns empty; a hole in the outline stays a hole.
- `campaign-planner.test.ts`: with `clipToArea`, no chunk polygon vertex lies outside the outline, chunk count drops or stays equal, `totalTiles` drops.
- `campaign-service.test.ts`: `createFromArea({ clipToArea: true })` passes `chunk_area` to every job and stores the outline.

---

## 5. Verification

Commands (run by you):

```powershell
cd app
npx vitest run geometry campaign-planner cell-search campaign-service
npm run typecheck
```

Manual, on the Delfinopolis case from the screenshot:

1. Stage 1: plan the city. Hexagons must tile the outline with shared edges and no gap, chunk count and tile count lower than the circle plan, and no chunk without a polygon.
2. Start the campaign and open a chunk: the tile log must contain no tile whose centre lies outside its hexagon.
3. Stage 2: press **Trim to city limit**, confirm the numbers, start. The tile log must contain no tile whose centre lies outside the outline.
4. Regression: a pre-existing campaign (no `chunk_area`) and a normal single scan must produce the same tiles as before.

---

## 6. Risks and rollback

- **Hexagon corners vs Google viewport**: a search is a viewport, not a polygon. A business just outside a hexagon can appear in the JSON of a tile that touches the border; it is dropped by the polygon filter, exactly as the radius filter drops it today.
- **Edge tiles are still shared by two chunks** (the footprint margin `halfDiagKm` keeps a tile that straddles the shared edge). That is bounded to border tiles, not the 21% area overlap of circles, and `mergedLeads` (campaign-service.ts:323) already deduplicates across chunks.
- **Lattice seam bugs**: covered by the tiling test in 3.7; wrong hexagon orientation (30 degrees off) shows up immediately as gaps or double-covered points.
- **`polygon-clipping` on a self-intersecting outline**: wrap `clipArea` and surface "This outline could not be clipped" instead of failing the plan call.
- **Rollback**: revert the stage commit. No DB migration, no schema change on existing rows; jobs without `chunk_area` and campaigns without a trimmed outline keep today's behaviour.

---

## 7. Out of scope

- Single scans started by hand stay circular (map preview `grid-overlay.tsx`, `search-job.ts:58`).
- Manual erase polygons (river, lake): the same `clipArea` function supports them later; the Trim tool only needs the city outline.
- The MCP description of `start_campaign` (`app/src/main/mcp/tools.ts:557`) still describes circles; it stays accurate because `chunk.area` is optional.