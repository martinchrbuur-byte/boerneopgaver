import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireSingleWriter } from '../../src/services/singleWriterService.js';

function fakeLocks() {
  const held = new Set();
  return {
    async request(name, options, callback) {
      assert.deepEqual(options, { mode: 'exclusive', ifAvailable: true });
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    }
  };
}

test('only one tab can write a family namespace until its lock is released', async () => {
  const locks = fakeLocks();
  const first = await acquireSingleWriter('family', locks);
  assert.equal(first.acquired, true);
  assert.deepEqual(await acquireSingleWriter('family', locks), { acquired: false, reason: 'occupied' });
  const other = await acquireSingleWriter('other-family', locks);
  assert.equal(other.acquired, true);
  await first.release();
  const next = await acquireSingleWriter('family', locks);
  assert.equal(next.acquired, true);
  await next.release();
  await other.release();
});

test('the app cannot acquire a writer when Web Locks are unavailable', async () => {
  assert.deepEqual(await acquireSingleWriter('family', {}), { acquired: false, reason: 'unsupported' });
});
