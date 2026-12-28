/**
 * What a job still has to do when it stops before covering its grid, and how
 * long the rest should take at the pace it just kept. Saved on the job at pause
 * so the next "Max time" comes from the last run instead of a guess.
 */
import type { JobWorkLeft } from "../store/jobs";
import type { JobSummary } from "../store/scan-store";

export interface RunWork {
  /** Base tiles already finished when this run began — a resume starts part-way. */
  tilesDoneAtStart: number;
  /** Totals from ScanStore.summary() at the moment the job stopped. */
  summary: JobSummary;
  /** Keywords the budget ran out on before they were reached. */
  keywordsLeft: number;
  /** Seconds this run spent searching. */
  runSeconds: number;
}

/** Below this many tiles finished, one run's pace is noise rather than a rate. */
const MIN_TILES_FOR_PACE = 3;

export function workLeft(w: RunWork): JobWorkLeft {
  const tiles = Math.max(0, w.summary.tilesTotal - w.summary.tilesDone);
  const finished = Math.max(0, w.summary.tilesDone - w.tilesDoneAtStart);
  const paceSec =
    w.runSeconds > 0 && finished >= MIN_TILES_FOR_PACE ? w.runSeconds / finished : null;
  return {
    tiles,
    keywords: Math.max(0, w.keywordsLeft),
    places: Math.max(0, w.summary.places - w.summary.placesDone),
    paceSec: paceSec === null ? null : Math.round(paceSec),
    minutes: paceSec === null || tiles === 0 ? null : Math.ceil((tiles * paceSec) / 60),
  };
}
