import { describe, expect, it } from "vitest";
import { workLeft } from "./work-left";
import type { JobSummary } from "../store/scan-store";

const summary = (over: Partial<JobSummary> = {}): JobSummary => ({
  tilesTotal: 120,
  tilesDone: 90,
  tilesFailed: 4,
  places: 41,
  placesDone: 30,
  withEmail: 10,
  withPhone: 20,
  ...over,
});

describe("workLeft", () => {
  it("counts the tiles, leads and keywords a stopped job still owes", () => {
    const left = workLeft({
      tilesDoneAtStart: 0,
      summary: summary(),
      keywordsLeft: 2,
      runSeconds: 900,
    });
    expect(left).toEqual({ tiles: 30, keywords: 2, places: 11, paceSec: 10, minutes: 5 });
  });

  it("paces on tiles finished in this run, not everything saved before it", () => {
    // 90 finished now, 60 when the run began: 30 tiles in 900 s is 30 s each, so
    // the remaining 30 need 15 min rather than the 45 a whole-history pace gives.
    const left = workLeft({
      tilesDoneAtStart: 60,
      summary: summary(),
      keywordsLeft: 0,
      runSeconds: 900,
    });
    expect(left.paceSec).toBe(30);
    expect(left.minutes).toBe(15);
  });

  it("waits for a few finished tiles before claiming a pace", () => {
    const left = workLeft({
      tilesDoneAtStart: 88,
      summary: summary(),
      keywordsLeft: 0,
      runSeconds: 300,
    });
    expect(left.paceSec).toBeNull();
    expect(left.minutes).toBeNull();
    expect(left.tiles).toBe(30);
  });

  it("rounds the estimate up to a whole minute", () => {
    const left = workLeft({
      tilesDoneAtStart: 80,
      summary: summary({ tilesTotal: 121 }),
      keywordsLeft: 0,
      runSeconds: 900,
    });
    expect(left.paceSec).toBe(90);
    expect(left.tiles).toBe(31);
    expect(left.minutes).toBe(47);
  });

  it("gives no tile estimate once the grid is covered but leads remain", () => {
    const left = workLeft({
      tilesDoneAtStart: 0,
      summary: summary({ tilesDone: 120 }),
      keywordsLeft: 0,
      runSeconds: 600,
    });
    expect(left.tiles).toBe(0);
    expect(left.minutes).toBeNull();
    expect(left.places).toBe(11);
  });

  it("never reports negative work for a checkpoint ahead of the plan", () => {
    const left = workLeft({
      tilesDoneAtStart: 0,
      summary: summary({ tilesTotal: 10, tilesDone: 20, places: 5, placesDone: 9 }),
      keywordsLeft: 0,
      runSeconds: 60,
    });
    expect(left.tiles).toBe(0);
    expect(left.places).toBe(0);
    expect(left.minutes).toBeNull();
  });
});
