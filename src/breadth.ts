import type { ScanRow } from './commands/scan.js';

export interface BreadthSnapshot {
  at: number;
  hours: number;
  scanned: number;
  upPct: number;
  /** Alias used by AI citations: % of scanned symbols with pass >= 6. */
  passPct: number;
  pass6Pct: number;
  pass7Pct: number;
}

/** B-04: the last scan summary, shared with the fact pack so AI sees regime breadth. */
export class BreadthStore {
  private last: BreadthSnapshot | null = null;

  record(rows: ScanRow[], hours: number, now = Date.now()): BreadthSnapshot {
    const scanned = rows.length;
    const up = rows.filter((row) => row.changePct > 0).length;
    const pass6 = rows.filter((row) => row.pass >= 6).length;
    const pass7 = rows.filter((row) => row.pass >= 7).length;
    const snapshot: BreadthSnapshot = {
      at: now,
      hours,
      scanned,
      upPct: scanned > 0 ? (up / scanned) * 100 : 0,
      passPct: scanned > 0 ? (pass6 / scanned) * 100 : 0,
      pass6Pct: scanned > 0 ? (pass6 / scanned) * 100 : 0,
      pass7Pct: scanned > 0 ? (pass7 / scanned) * 100 : 0
    };
    this.last = snapshot;
    return snapshot;
  }

  snapshot(): BreadthSnapshot | null {
    return this.last;
  }
}

export const breadthStore = new BreadthStore();
