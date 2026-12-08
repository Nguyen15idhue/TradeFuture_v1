import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';

test('config exposes valid defaults', () => {
  assert.equal(typeof config.port, 'number');
  assert.ok(config.port > 0);
  assert.equal(typeof config.ai.briefModel, 'string');
  assert.ok(config.ai.briefModel.length > 0);
});
