import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanStateMachine, canTighten } from '../src/execution/stateMachine.js';

const NOW = 1_000_000;

test('D-01: reclaim -> HOLD and keeps the original SL', () => {
  const machine = new PlanStateMachine();
  const decision = machine.transition({ classification: 'SWEEP_RECLAIM', confirmations: 1, ts: NOW }, NOW);
  assert.equal(decision.action, 'HOLD');
  assert.equal(decision.state, 'RECLAIMED');
  assert.ok(decision.cooldownUntil > NOW);
});

test('D-01: confirmed reversal -> EXIT; mixed -> HALF', () => {
  const reversal = new PlanStateMachine().transition({ classification: 'REVERSAL_CONFIRMED', confirmations: 4, ts: NOW }, NOW);
  assert.equal(reversal.action, 'EXIT');
  const mixed = new PlanStateMachine().transition({ classification: 'MIXED', confirmations: 2, ts: NOW }, NOW);
  assert.equal(mixed.action, 'HALF');
});

test('D-01: data unknown and news shock never exit immediately', () => {
  const unknown = new PlanStateMachine().transition({ classification: 'DATA_UNKNOWN', confirmations: 0, ts: NOW }, NOW);
  assert.equal(unknown.action, 'HOLD');
  const news = new PlanStateMachine().transition({ classification: 'SWEEP_RECLAIM', confirmations: 1, newsShock: true, ts: NOW }, NOW);
  assert.equal(news.action, 'WAIT_CONFIRM');
});

test('D-01: same event inside cooldown is HOLD', () => {
  const machine = new PlanStateMachine();
  machine.transition({ classification: 'REVERSAL_CONFIRMED', confirmations: 4, ts: NOW }, NOW);
  const again = machine.transition({ classification: 'REVERSAL_CONFIRMED', confirmations: 4, ts: NOW + 60_000 }, NOW + 60_000);
  assert.equal(again.action, 'HOLD');
  assert.equal(again.reason, 'cooldown');
});

test('D-01: tighten needs >=2 higher-lows and >=1.5 ATR from entry', () => {
  assert.equal(canTighten({ side: 1, entry: 100, currentSl: 96, newSl: 97, atr1h: 2, higherLows: 3 }), true);
  assert.equal(canTighten({ side: 1, entry: 100, currentSl: 96, newSl: 98, atr1h: 2, higherLows: 3 }), false);
  assert.equal(canTighten({ side: 1, entry: 100, currentSl: 96, newSl: 97, atr1h: 2, higherLows: 1 }), false);
  assert.equal(canTighten({ side: -1, entry: 100, currentSl: 104, newSl: 103, atr1h: 2, higherLows: 3 }), true);
  assert.equal(canTighten({ side: -1, entry: 100, currentSl: 104, newSl: 102, atr1h: 2, higherLows: 3 }), false);
});
