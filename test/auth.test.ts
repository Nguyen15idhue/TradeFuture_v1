import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../src/auth.js';

test('password hash verifies the right password and rejects the wrong one', async () => {
  const { hash, salt } = await hashPassword('correct horse battery staple');
  assert.equal(await verifyPassword('correct horse battery staple', hash, salt), true);
  assert.equal(await verifyPassword('wrong password', hash, salt), false);
});

test('password hashes are salted', async () => {
  const first = await hashPassword('same password');
  const second = await hashPassword('same password');
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
  assert.equal(await verifyPassword('same password', first.hash, first.salt), true);
  assert.equal(await verifyPassword('same password', second.hash, second.salt), true);
});
