import assert from 'node:assert/strict';
import test from 'node:test';
import { retryMongoStartup } from '../src/utils/mongoStartupRetry.js';

test('retries transient MongoDB startup failures with increasing capped delays', async () => {
  let attempts = 0;
  const delays = [];
  const retryLogs = [];
  const result = await retryMongoStartup(async () => {
    attempts += 1;
    if (attempts <= 7) {
      const cause = Object.assign(new Error('network failure'), {
        name: 'MongoNetworkError',
        code: 'ETIMEDOUT',
      });
      const error = Object.assign(new Error('server selection timed out'), {
        name: 'MongooseServerSelectionError',
        cause,
      });
      throw error;
    }
    return 'ready';
  }, {
    sleep: async (delayMs) => delays.push(delayMs),
    onRetry: (entry) => retryLogs.push(entry),
  });

  assert.equal(result, 'ready');
  assert.equal(attempts, 8);
  assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  assert.equal(retryLogs.length, 7);
});

test('does not retry non-transient MongoDB errors', async () => {
  const error = Object.assign(new Error('authentication failed'), {
    name: 'MongoServerError',
    code: 18,
  });
  let attempts = 0;
  let waits = 0;

  await assert.rejects(
    retryMongoStartup(async () => {
      attempts += 1;
      throw error;
    }, { sleep: async () => { waits += 1; }, onRetry: () => assert.fail('unexpected retry') }),
    error,
  );
  assert.equal(attempts, 1);
  assert.equal(waits, 0);
});
