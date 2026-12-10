import type { EventClassification } from './classifier.js';

export type MonitorState = 'NORMAL' | 'SWEEP_SUSPECTED' | 'RECLAIMED' | 'REVERSAL' | 'MIXED' | 'NEWS_SHOCK' | 'DATA_UNKNOWN';
export type MonitorAction = 'HOLD' | 'HALF' | 'EXIT' | 'WAIT_CONFIRM' | 'TIGHTEN';

export interface StateEvent {
  classification: EventClassification;
  confirmations: number;
  newsShock?: boolean;
  ts: number;
}

export interface StateDecision {
  state: MonitorState;
  action: MonitorAction;
  reason: string;
  cooldownUntil: number;
}

const COOLDOWN_MS = {
  RECLAIMED: 30 * 60_000,
  REVERSAL: 60 * 60_000,
  NEWS_SHOCK: 15 * 60_000,
  MIXED: 30 * 60_000,
  DATA_UNKNOWN: 15 * 60_000
} as const;

/** D-01: every action is a state transition on a closed-bar event, with cooldown. */
export class PlanStateMachine {
  private state: MonitorState = 'NORMAL';
  private cooldownUntil = 0;
  private lastClassification: EventClassification | null = null;

  current(): { state: MonitorState; cooldownUntil: number } {
    return { state: this.state, cooldownUntil: this.cooldownUntil };
  }

  transition(event: StateEvent, now = Date.now()): StateDecision {
    if (event.newsShock) {
      this.state = 'NEWS_SHOCK';
      this.cooldownUntil = now + COOLDOWN_MS.NEWS_SHOCK;
      this.lastClassification = event.classification;
      return { state: this.state, action: 'WAIT_CONFIRM', reason: 'news shock ±15p', cooldownUntil: this.cooldownUntil };
    }
    if (event.classification === 'DATA_UNKNOWN') {
      this.state = 'DATA_UNKNOWN';
      this.cooldownUntil = now + COOLDOWN_MS.DATA_UNKNOWN;
      this.lastClassification = event.classification;
      return { state: this.state, action: 'HOLD', reason: 'data unknown: giữ SL gốc', cooldownUntil: this.cooldownUntil };
    }
    if (now < this.cooldownUntil && this.lastClassification === event.classification) {
      return { state: this.state, action: 'HOLD', reason: 'cooldown', cooldownUntil: this.cooldownUntil };
    }

    switch (event.classification) {
      case 'SWEEP_RECLAIM':
        this.state = 'RECLAIMED';
        this.cooldownUntil = now + COOLDOWN_MS.RECLAIMED;
        this.lastClassification = event.classification;
        return { state: this.state, action: 'HOLD', reason: 'reclaim: giữ SL gốc, không dời', cooldownUntil: this.cooldownUntil };
      case 'REVERSAL_CONFIRMED':
        this.state = 'REVERSAL';
        this.cooldownUntil = now + COOLDOWN_MS.REVERSAL;
        this.lastClassification = event.classification;
        return { state: this.state, action: 'EXIT', reason: `reversal ${event.confirmations}/4`, cooldownUntil: this.cooldownUntil };
      case 'MIXED':
        this.state = 'MIXED';
        this.cooldownUntil = now + COOLDOWN_MS.MIXED;
        this.lastClassification = event.classification;
        return { state: this.state, action: 'HALF', reason: `mixed ${event.confirmations}/4`, cooldownUntil: this.cooldownUntil };
      default:
        this.state = 'NORMAL';
        this.cooldownUntil = 0;
        this.lastClassification = event.classification;
        return { state: this.state, action: 'HOLD', reason: 'noise', cooldownUntil: 0 };
    }
  }
}

export interface TightenInput {
  side: 1 | -1;
  entry: number;
  currentSl: number;
  newSl: number;
  atr1h: number;
  higherLows: number;
}

/** D-01 (b): only tighten with ≥2 confirmed higher-lows and SL ≥1.5 ATR from entry. */
export function canTighten(input: TightenInput): boolean {
  if (input.higherLows < 2 || !(input.atr1h > 0)) return false;
  const distance = Math.abs(input.entry - input.newSl) / input.atr1h;
  if (distance < 1.5) return false;
  return input.side === 1
    ? input.newSl > input.currentSl && input.newSl < input.entry
    : input.newSl < input.currentSl && input.newSl > input.entry;
}
