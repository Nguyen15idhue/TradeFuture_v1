import test from 'node:test';
import assert from 'node:assert/strict';
import { diffPresence, latestPresenceBatch, type PresenceRow } from '../src/registry.js';

const row = (symbol: string, contractType: string, filtersHash: string): PresenceRow => ({
  env: 'demo', symbol, contractType, status: 'TRADING', qv24h: 50_000_000, filtersHash, firstSeen: 1, lastSeen: 2
});

test('diffPresence reports missing, filter and contract changes', () => {
  const data = [row('BTCUSDT', 'PERPETUAL', 'a'), row('INTCUSDT', 'TRADIFI_PERPETUAL', 'b'), row('ONLYDATA', 'PERPETUAL', 'c')];
  const exec = [row('BTCUSDT', 'PERPETUAL', 'a2'), row('INTCUSDT', 'PERPETUAL', 'b'), row('ONLYEXEC', 'PERPETUAL', 'd')];
  const diff = diffPresence(data, exec);
  assert.deepEqual(diff.missingInExec, ['ONLYDATA']);
  assert.deepEqual(diff.missingInData, ['ONLYEXEC']);
  assert.deepEqual(diff.filterChanged, ['BTCUSDT']);
  assert.deepEqual(diff.contractTypeChanged, ['INTCUSDT']);
});

test('latestPresenceBatch drops symbols that disappeared from the newest sync', () => {
  const current = [row('BTCUSDT', 'PERPETUAL', 'a'), row('ETHUSDT', 'PERPETUAL', 'b')].map((r) => ({ ...r, lastSeen: 200 }));
  const vanished = { ...row('GONEUSDT', 'PERPETUAL', 'z'), lastSeen: 100 };
  const batch = latestPresenceBatch([...current, vanished]);
  assert.deepEqual(batch.map((r) => r.symbol), ['BTCUSDT', 'ETHUSDT']);

  const diff = diffPresence(batch, [row('BTCUSDT', 'PERPETUAL', 'a')].map((r) => ({ ...r, lastSeen: 200 })));
  assert.deepEqual(diff.missingInExec, ['ETHUSDT']);
});
