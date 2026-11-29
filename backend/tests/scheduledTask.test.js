import assert from 'node:assert/strict';
import test from 'node:test';
import { runScheduledTask } from '../src/utils/scheduledTask.js';

test('scheduled task failures are reported without exposing database details or escaping', async () => {
  const logs = [];
  const failed = await runScheduledTask(
    'archive_expired_events',
    async () => {
      throw Object.assign(new Error('mongodb://private-host with topology details'), {
        name: 'MongoServerSelectionError',
        code: 91,
      });
    },
    (message) => logs.push(JSON.parse(message)),
  );

  assert.equal(failed, false);
  assert.deepEqual(logs, [{
    event: 'scheduled_task_failure',
    task: 'archive_expired_events',
    errorName: 'MongoServerSelectionError',
    errorCode: 91,
  }]);
});

test('scheduled task failures do not prevent later scheduled runs', async () => {
  let runs = 0;
  const logger = () => {};

  assert.equal(await runScheduledTask('archive_expired_events', async () => {
    runs += 1;
    throw new Error('temporary database outage');
  }, logger), false);

  assert.equal(await runScheduledTask('archive_expired_events', async () => {
    runs += 1;
  }, logger), true);
  assert.equal(runs, 2);
});
