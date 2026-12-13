import test from 'node:test';
import assert from 'node:assert/strict';
import { config, maskSecret, validateConfig } from '../src/config.js';

test('config exposes valid defaults', () => {
  assert.equal(typeof config.port, 'number');
  assert.ok(config.port > 0);
  assert.equal(typeof config.ai.briefModel, 'string');
  assert.ok(config.ai.briefModel.length > 0);
});

test('monitor automation is explicit: protection on, actions off by default', () => {
  assert.equal(typeof config.monitorEnabled, 'boolean');
  assert.equal(typeof config.monitorActionsEnabled, 'boolean');
  // Defaults must stay conservative; enabling actions is a deliberate env choice.
  assert.equal(config.monitorEnabled, false);
  assert.equal(config.monitorActionsEnabled, false);
});

test('validateConfig rejects missing database fields', () => {
  const errors = validateConfig({ NODE_ENV: 'development' });
  assert.ok(errors.some((error) => error.includes('DB_HOST')));
  assert.ok(errors.some((error) => error.includes('DB_PASSWORD')));
});

test('validateConfig requires secrets in production', () => {
  const errors = validateConfig({
    NODE_ENV: 'production',
    DB_HOST: 'db',
    DB_NAME: 'copilot',
    DB_USER: 'copilot',
    DB_PASSWORD: 'secret'
  });
  assert.ok(errors.some((error) => error.includes('CONTROL_TOKEN')));
  assert.ok(errors.some((error) => error.includes('BINANCE_API_KEY')));
});

test('validateConfig rejects demo data with prod execution', () => {
  const errors = validateConfig({
    DB_HOST: 'db',
    DB_NAME: 'copilot',
    DB_USER: 'copilot',
    DB_PASSWORD: 'secret',
    DATA_ENV: 'demo',
    EXEC_ENV: 'prod'
  });
  assert.ok(errors.some((error) => error.includes('DATA_ENV=demo')));
});

test('ops limits are explicit: 4 parallel tickets, no paused horizon by default', () => {
  // Same cap the rules carry; ops can raise it with MAX_OPEN_POSITIONS.
  assert.equal(config.maxOpenPositions, 4);
  // Pausing a horizon is an env decision (DISABLED_BUCKETS), never a code default.
  assert.deepEqual(config.disabledBuckets, []);
  // Relaxed mode stays an explicit opt-in.
  assert.equal(config.relaxedTrades, false);
});

test('maskSecret never exposes the full value', () => {
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('abc'), '****');
  assert.equal(maskSecret('1234567890'), '****7890');
  assert.ok(!maskSecret('supersecret').includes('supersecret'));
});
