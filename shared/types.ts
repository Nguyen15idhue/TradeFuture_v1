export type Intent = 'scan' | 'analyze' | 'explain';

export type Verdict = 'enter' | 'wait' | 'no_trade' | 'info';

export type Side = 'LONG' | 'SHORT';

export type OrderType = 'LIMIT' | 'MARKET';

export interface Fact {
  label: string;
  value: string;
  ts: number;
  source: string;
}

export interface Ticket {
  symbol: string;
  side: Side;
  type: OrderType;
  entry: number;
  sl: number;
  tp1: number;
  tp2?: number;
  qty: number;
  riskUsd: number;
  rr: number;
  trigger?: string;
  expiresAt?: number;
}

export interface Brief {
  id: string;
  symbol: string;
  intent: Intent;
  verdict: Verdict;
  horizonMinutes: number;
  ticket?: Ticket;
  rationale: string;
  facts: Fact[];
}

export type ChatEvent =
  | { type: 'stage'; stage: string }
  | { type: 'delta'; text: string }
  | { type: 'ticket'; ticket: Ticket }
  | { type: 'facts'; facts: Fact[] }
  | { type: 'done'; costUsd?: number; tokens?: number }
  | { type: 'error'; message: string };
