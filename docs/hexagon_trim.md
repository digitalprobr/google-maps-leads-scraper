# Chunk shapes and the Trim tool

Two stages:

1. **Hexagon chunks** - shipped. A chunk is one cell of a hex lattice instead of a circle; neighbours share an edge and a tile belongs to one chunk only.
2. **Trim tool** - the plan below: one button and a confirm dialog; every chunk is clipped to the city outline, so nothing outside the city limit is searched.

No database migration in either stage. `jobs.data.chunk_area` is an optional JSON field; rows without it keep the old circle behaviour.

---

## 0. The model: one field, two shapes

A chunk always carries a polygon in `chunk_area`. There is no "trimmed" flag and no second code path:

| Shape | When | Comes from |
| --- | --- | --- |
| Hexagon | every chunk, on creation | the hex lattice cell (`hexRing`) |
| Polygon | after the user trims | hexagon ∩ city outline (`clipArea`) |

Both are the same `{ type: "MultiPolygon", coordinates }` value, and every consumer is already generic:

- tile filter: the tile's **centre lies inside** `chunk_area` (`insideAreaTileFilter`, `geometry.ts:147`)
- result filter: `pointInArea(chunkArea, …)` (`grid-scan.ts:263`)
- map: `<GeoJSON data={c.area}>` when `chunk_area` exists, `<Circle>` for legacy jobs (`campaigns-view.tsx:120-130`)
- planner count: `planBaseTiles(lat, lon, R, zoom, keep)` on the same polygon (`campaign-planner.ts:167-170`)

Trimming therefore changes **the value of `chunk_area`**, not the pipeline: same filters, same scan, same store, same map code.

One special case already shipped: a **lone chunk** owns the outline itself (`campaign-planner.ts:162-166`). With one chunk there is no neighbour to share an edge with, so a hexagon around the area would only add searches on ground outside the outline. Trim is a no-op for that case.

---

## 1. Stage 1 as shipped

| Fact | Where |
| --- | --- |
| Chunk polygon = hexagon lattice cell, `hexRing` corners at `30° + 60k`, rows `1.5·R` apart | `geometry.ts:240-253` (`hexRing`), `264-274` (`coverWithHexagons`) |
| A tile belongs to the chunk when its **centre is inside** the polygon | `geometry.ts:147-149` (`insideAreaTileFilter`), `grid-scan.ts:139` |
| Plan and scan use the same filter and the same polygon | `campaign-planner.ts:72-74`, `167-170` |
| A polygon smaller than one tile keeps the nearest tile instead of planning 0 tiles | `grid.ts:184-203` (`clipAndOrderCells`) |
| Tile estimate builds its grid at the chunk's own longitude | `campaign-planner.ts:82-90` (`tileCount(lat, lon, …)`) |
| Lone chunk of an area campaign owns the outline itself | `campaign-planner.ts:162-166` |
| Types: `JobData.chunk_area`, `CampaignDetails.chunks[].area`, `MapChunk.area` | `store/jobs.ts:60`, `campaign-service.ts:142`, `campaigns-view.tsx:86` |

Three things were corrected against the first version of this document:

1. **Rule: centre inside, not "square touches".** "Touches" kept every tile whose footprint overlapped the hexagon, which is its whole bounding square on a coarse grid: a 4×4 chunk kept 16 tiles of 16, a 3 km hexagon kept 185 tiles instead of 148 (25 % of the searches wasted on tiles whose results `pointInArea` then dropped).
2. **Coverage still holds without the loose rule.** The search viewport is 600×800 px for a tile of 0.6 × the 600 px width, so a tile's viewport reaches 0.83 tile widths sideways and 1.11 up and down, while the nearest tile centre is at most 0.71 tile widths away (half diagonal). Measured: 0.00 % of a hexagon lattice uncovered across 400-tile chunks.
3. **An empty raster is a silent failure.** With the centre rule a polygon smaller than a tile holds no tile centre; `clipAndOrderCells` now keeps the tile over the centre, otherwise the scan would finish "completed" having searched nothing.

---

## 2. Stage 2 - Trim tool

### 2.1 What trimming does

For a multi-chunk campaign: replace each chunk's hexagon with **hexagon ∩ city outline**, drop the chunks that leave nothing, and count the tiles on the result. A chunk goes from 6 corners to a polygon: it may be concave, have holes, or be several pieces.

Nothing else changes. `chunk_area` is that polygon; the tile rule, the result filter, the map and the store keep working on it unchanged.

### 2.2 Geometry: the intersection

`npm install polygon-clipping` (MIT, pure JS, no native build). Needed for a correct `A ∩ B` on real outlines: Sutherland-Hodgman is only exact with a convex *clipper* and needs per-ring care with holes.

`app/src/main/scraper/geometry.ts`:

```ts
/** Boolean intersection, back into the existing Area shape (outer rings + holes). */
export function intersectAreas(a: Area, b: Area): Area;
/** Intersect, simplify to the plan tolerance and drop empty pieces. */
export function clipArea(a: Area, by: Area, toleranceKm: number): Area;
```

- `clipArea` simplifies the result at `OUTLINE_TOLERANCE_KM` (0.1 km, `campaign-service.ts:161`) and returns `{ polygons: [] }` when nothing is left, so the planner can drop the chunk.
- Wrap the library call: on failure throw `Error("This outline could not be trimmed")`, so a plan never carries a broken polygon.
- **Self-intersecting outline - verified, not assumed** (polygon-clipping 0.15.7, bowtie probe): the library does not throw. It splits the ring into separate pieces with the **even-odd** rule, which is the same rule the app's own `pointInArea` uses, so tiles and results stay consistent with what the map draws. No self-intersection check is added; the `catch` covers library failures only.

If adding a dependency is rejected, the alternative is Sutherland-Hodgman with the **hexagon** as the convex clipper (6 half-planes from `hexRing`, the outline as subject, once per ring). Point-in-polygon with even-odd stays correct; the drawn polygon may show a hairline bridge where the outline enters the cell twice and cannot be split into separate pieces. Use it only as a fallback.

### 2.3 Tile rule once a chunk is trimmed

Keep `insideAreaTileFilter(chunkPolygon)` - one rule for hexagons and clipped polygons alike.

Known limit of the centre rule, measured: the raster leaves a thin strip at the **outer** boundary of the searched shape outside every tile's viewport, because the nearest tile centre for a point just inside the edge can sit outside the polygon. Circles of 0.6-4 km: 0.00-1.16 % of the area (worst on 4-tile grids, 0 % from roughly 15 tiles across). For a hexagon that strip is covered by the neighbour chunk. For the **city limit** there is no neighbour, so a business sitting on the limit can be missed.

Rule for trimmed chunks (bounded, and never outside the city):

```
keep(tile) = inside(chunkPolygon)
          || (inside(outline) && distanceToAreaKm(chunkPolygon, tile.lat, tile.lon) <= tileHalfDiagonal)
```

A tile may hang over the hexagon seam, but only while its centre is still inside the outline. Measured cost: one border ring, 4-8 % more tiles on a trimmed plan; measured saving of the old loose rule elsewhere: 25 % (see §1).

One helper, used by both the planner count and the scanner:

```ts
export function insideAreaTileFilter(area: Area, clip?: Area): CellFilter;
```

### 2.4 Chunks that vanish

- `clipArea` empty → the chunk is dropped from the plan.
- every chunk empty (outline disjoint from the lattice, or smaller than one cell) → `chunks: []` and a warning, the same path as `tooMany`.
- numbering stays dense: the labels are re-issued as `Chunk 1..N` after dropping.
- `ChunkPlan.chunkCount` and `radiusM` unchanged in meaning (circumradius of the lattice cell).

### 2.5 Performance

- Clip against the outline **after** `simplifyArea` (already done in `campaign-service.ts:262`), never the raw upload.
- `parseArea` already rejects outlines over 400 000 vertices (`geometry.ts:24`).
- Skip the boolean when the hexagon does not touch the outline: `distanceToAreaKm(outline, lat, lon) > radiusKm` - the lattice loop in `coverWithHexagons` already computes this distance for its own filter, so it is reuse, not new work.
- `PLAN_LIMIT` (5000 chunks) bounds the loop; clipping 5000 hexagons against a 10 000-vertex outline is the worst realistic case and runs offline in the plan call.

### 2.6 Wiring

| File | Change |
| --- | --- |
| `campaign-planner.ts:38-44` | `PlanOptions.clipToArea?: boolean` |
| `campaign-planner.ts:162-166` | `hex: single ? area : clipToArea ? clipArea(hexArea(lat, lon, R), area, tol) : hexArea(lat, lon, R)`; skip when the clip is empty |
| `campaign-planner.ts:167-170` | `totalTiles` already counts `s.hex`, so it counts the clipped polygon with no change |
| `campaign-planner.ts:72-74` | `hexFilter` becomes `insideAreaTileFilter(polygon, clipToArea ? area : undefined)` (§2.3) |
| `schemas.ts:84-99` | `AreaCampaignStartSchema.clipToArea: z.boolean().optional()` |
| `campaign-service.ts:261-265` | `planFor` already forwards `...opts`; nothing to add |
| `campaign-service.ts:279-282` | `createFromArea` passes `clipToArea: req.clipToArea` |
| `ipc.ts:393-396` | `campaign:plan` takes `clipToArea` in its opts object |
| `api-types.ts:405-416` | `AreaCampaignRequest.clipToArea?: boolean` |
| `api-types.ts:556-560` | `planCampaign(area, opts?: { strategy?; targetTiles?; clipToArea? })` |

No store, schema or preload change for the polygon itself: `chunk_area` already accepts any MultiPolygon (`store/jobs.ts:60`, `schemas.ts:42`), and the scan already uses it for tiles and results.

**Gap found while implementing 2.3: the scan has no outline.** The planner count can apply the §2.3 rule (`area` is in scope), but `grid-scan.ts` only receives the chunk polygon from `jobs.data.chunk_area`; the outline lives on the campaign row. A trimmed chunk therefore carries the outline too, as its own optional JSON field (`chunk_clip`) - the same no-migration pattern as `chunk_area`:

| File | Change |
| --- | --- |
| `store/jobs.ts:60` | `JobData.chunk_clip?: { type: "MultiPolygon"; coordinates }` |
| `schemas.ts:42` | `ScrapeStartSchema.chunk_clip: z.unknown().optional()` |
| `campaign-service.ts:240` | `create` sends `chunk_clip: areaToGeoJson(opts.area)` on `trimmed` chunks |
| `engine.ts:369` | parses `data.chunk_clip`, passes it to `GridScanner` as `outline` |
| `grid-scan.ts:100` | `GridScanOptions.outline?: Area`; `insideAreaTileFilter(area, o.outline)` |

### 2.7 The button and the confirm dialog

In `campaigns-view.tsx`:

- Planning is one effect keyed on `[area, strategy, targetTiles]` (`:218-235`) calling `api.planCampaign(area, { strategy, targetTiles })` (`:223`). Add a `clipToArea` state, pass it in those options and add it to the deps: preview and start then cannot disagree.
- Plan card (`:617-639`, under "18 chunks of 8.7 km"): a **Trim to city limit** button, enabled when an outline exists and `clipToArea` is false. It only plans with `clipToArea: true` (no job is created) into a temporary value, then opens the existing `ui/dialog`:

  ```
  Trim to the city limit?

  Only the area inside Delfinopolis, Minas Gerais will be searched.
  Chunks   18 -> 14
  Tiles    7169 -> 5900
  Time     4.0 h -> 3.3 h

  [ Cancel ]  [ Trim and use ]
  ```

- **Trim and use** sets `clipToArea = true` (the effect re-plans, the map redraws clipped chunks, some disappear) and the **Start campaign** button (`:641`) sends the flag in `createFromArea`.
- **Undo trim** sets `clipToArea = false` and the untrimmed plan comes back.
- A lone chunk needs no button: it already owns the outline (§0).

### 2.8 Tests

- `geometry.test.ts`: `clipArea(square, half)` has half the area; a hexagon fully inside the outline comes back unchanged; a hexagon with no overlap returns empty; a hole in the outline stays a hole; an outline that enters one cell twice returns two polygons; an unreadable outline throws.
- `campaign-planner.test.ts`: with `clipToArea` every vertex of every chunk polygon is inside the outline; chunk count and `totalTiles` never increase; chunks with no overlap are gone and the labels stay dense; a one-chunk area is unchanged by the flag.
- `grid-scan.test.ts`: no tile is searched whose centre lies outside the outline; a tile whose centre is inside the outline but outside the hexagon is kept only under the §2.3 rule; a clipped sliver thinner than a tile still searches the tile over its centre (`grid.ts:184-203`).
- `campaign-service.test.ts`: `createFromArea({ clipToArea: true })` puts the clipped polygon on every job and still stores the outline once on the campaign; `planArea(..., { clipToArea: true })` reports the smaller tile count.
- `campaigns-view`: no renderer test exists for this view today; the plan numbers are the ones the planner returned, so they are covered by the planner tests.

### 2.9 Risks

- **Self-intersecting outline**: not a failure - the library splits it even-odd, matching `pointInArea` (verified, see §2.2). The `catch` in `intersectAreas` stays as a guard for library crashes: a plan never carries a half-built polygon.
- **Boundary strip**: without the §2.3 rule, 0-1.16 % of the area can sit outside every tile viewport. With it, the strip is covered and no tile outside the city is searched.
- **Edge tiles shared by two chunks**: the §2.3 overhang means a border tile can be searched by both chunks that share that seam. Bounded to one ring, and `mergedLeads` (`campaign-service.ts:334`) already deduplicates across chunks.
- **Rollback**: revert the commit. `clipToArea` is optional and false by default; existing jobs keep the polygon they were created with; no migration.

### 2.10 Out of scope

- Manual erase polygons (river, lake, airport): `clipArea` supports them later; the Trim tool only needs the city outline.
- Hand-started single scans stay circular (`grid-overlay.tsx`, `search-job.ts`).
- The MCP `start_campaign` description (`mcp/tools.ts`) stays accurate because `chunk_area` is optional and unchanged in shape.

---

## 3. Verification

```powershell
cd app
npx vitest run geometry campaign-planner cell-search campaign-service
npm run typecheck
```

Manual, on a city outline that overhangs its hexagons:

1. Plan the city untrimmed: note chunks, tiles, time.
2. Press **Trim to city limit**: the dialog numbers equal a fresh plan with `clipToArea: true`; the map shows clipped chunks, none outside the outline.
3. Start and open a chunk: no tile in the tile log has its centre outside the outline; no lead lies outside the outline.
4. **Undo trim** restores the untrimmed plan; a lone-chunk area shows no Trim button.
5. Regression: a pre-existing campaign (no `chunk_area`) and a hand-started scan produce the same tiles as before.


