import type { FactPackService } from '../factpack.js';
import type { UniverseService } from '../universe.js';
import type { UniverseScanner } from '../commands/scan.js';
import type { ScanService } from '../commands/scanService.js';
import type { PlanStore } from '../commands/planStore.js';
import type { AiReviewFn } from '../commands/service.js';
import type { Journal } from '../journal.js';
import type { PrivateClient, PositionRow, AlgoRow } from '../exchange/private.js';
import type { ExecutionService } from '../execution/executor.js';
import type { KillSwitch } from '../execution/killSwitch.js';
import type { SlowClock } from '../slowClock.js';

/** Read-only dependencies: ASK must not be able to write an order. */
export interface ReadDeps {
  universe: UniverseService;
  factPack: FactPackService;
  plans: PlanStore;
  scanner: UniverseScanner;
  /** Shared single-flight scanner; when present chat reuses the UI's sweep. */
  scan?: ScanService;
  aiReview?: AiReviewFn;
  positions?: () => Promise<{ positions: PositionRow[]; algos: AlgoRow[] }>;
  journal?: Pick<Journal, 'list'>;
  equity?: number;
  slowClock?: SlowClock;
}

export type AskDeps = ReadDeps;

export interface ExecuteDeps extends ReadDeps {
  executor: ExecutionService | null;
  privateClient: PrivateClient | null;
  killSwitch: KillSwitch;
  journal: Journal;
  paper: boolean;
  execPrice?: (symbol: string, side: 1 | -1) => Promise<number | null>;
  /** Override MAX_SAME_SIDE_POSITIONS (tests); defaults to config. */
  maxSameSidePositions?: number;
  /** Override MAX_OPEN_POSITIONS (tests); defaults to config. */
  maxOpenPositions?: number;
}

// Compile-time guard: ASK must never gain a write dependency.
type ForbiddenAskKeys = 'executor' | 'privateClient';
type AskHasNoWriteDeps = Extract<keyof AskDeps, ForbiddenAskKeys> extends never ? true : never;
const askDepsGuard: AskHasNoWriteDeps = true;
void askDepsGuard;
