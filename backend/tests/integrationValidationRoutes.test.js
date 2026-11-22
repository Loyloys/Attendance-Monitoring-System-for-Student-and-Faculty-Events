import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { __setAdminSettingsAccessForTests } from '../src/services/adminSettingsAccessService.js';
import { agent, createUser, login, reset, send, setup, teardown } from './helpers.js';

process.env.INTEGRATION_VALIDATION_RATE_LIMIT = '2';

before(setup);
after(teardown);
beforeEach(async () => {
  __setAdminSettingsAccessForTests({ pin: '123456' });
  await reset();
});

test('integration health endpoints require administrator authentication and settings PIN, and validation is rate-limited', async () => {
  assert.equal((await agent().get('/api/admin/settings/integrations/')).status, 401);

  await createUser({ username: 'ADM001', role: 'admin' });
  const { agent: admin } = await login('ADM001');
  assert.equal((await admin.get('/api/admin/settings/integrations/')).status, 403);

  const pin = await send(admin, 'post', '/api/admin/settings/access/verify-pin/', { pin: '123456' });
  assert.equal(pin.status, 200);
  const statuses = await admin.get('/api/admin/settings/integrations/');
  assert.equal(statuses.status, 200);
  assert.equal(statuses.body.length, 6);
  assert.equal(statuses.body.some(status => 'secret' in status || 'credentials' in status), false);

  const first = await send(admin, 'post', '/api/admin/settings/integrations/google_oauth/validate/', {});
  const second = await send(admin, 'post', '/api/admin/settings/integrations/google_oauth/validate-draft/', {
    clientId: '1234567890-draft.apps.googleusercontent.com',
  });
  const limited = await send(admin, 'post', '/api/admin/settings/integrations/google_oauth/validate/', {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.status, 'PENDING');
  assert.equal(limited.status, 429);
});
