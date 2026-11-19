import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEvent, createUser, getModels, login, minutes, reset, send, setup, teardown } from './helpers.js';

before(setup);
after(teardown);
beforeEach(reset);

test('successful login and profile update create safe audit entries', async () => {
  const { user } = await createUser({ username: 'STU001', role: 'student', name: 'Student One' });
  const client = await login('STU001');
  const loginEntry = await getModels().AuditLog.findOne({ action: 'login_succeeded', targetUserId: user._id }).lean();
  assert.ok(loginEntry);
  assert.match(loginEntry.detail, /application credentials/);

  const updated = await send(client.agent, 'patch', '/api/profile/', { name: 'Student Renamed', phone: '123' });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const profileEntry = await getModels().AuditLog.findOne({ action: 'profile_updated', targetUserId: user._id }).lean();
  assert.ok(profileEntry);
  assert.match(profileEntry.detail, /name/);
  assert.doesNotMatch(profileEntry.detail, /123/);
});

test('registration and cancellation each create one successful audit entry', async () => {
  const { user } = await createUser({ username: 'STU001', role: 'student' });
  const client = await login('STU001');
  const event = await createEvent(user, {
    name: 'Registration Audit Event',
    startsAt: new Date(Date.now() + minutes(30)),
    endsAt: new Date(Date.now() + minutes(150)),
    checkInOpensAt: new Date(Date.now() + minutes(1)),
    checkInClosesAt: new Date(Date.now() + minutes(150)),
    registrationRequired: true,
  });

  const registered = await send(client.agent, 'post', `/api/events/${event._id}/registrations/`);
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  const repeated = await send(client.agent, 'post', `/api/events/${event._id}/registrations/`);
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  const cancelled = await send(client.agent, 'delete', `/api/events/${event._id}/registrations/`);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));

  assert.equal(await getModels().AuditLog.countDocuments({ action: 'event_registered', targetUserId: user._id, targetEventId: event._id }), 1);
  assert.equal(await getModels().AuditLog.countDocuments({ action: 'event_registration_cancelled', targetUserId: user._id, targetEventId: event._id }), 1);
});

test('failed registration does not create an audit entry', async () => {
  const { user } = await createUser({ username: 'STU001', role: 'student' });
  const client = await login('STU001');
  const response = await send(client.agent, 'post', '/api/events/not-an-event/registrations/');
  assert.equal(response.status, 400);
  assert.equal(await getModels().AuditLog.countDocuments({ action: 'event_registered', targetUserId: user._id }), 0);
});

test('activity log remains admin-only and returns actor and event metadata', async () => {
  const { user: admin } = await createUser({ username: 'ADM001', role: 'admin', name: 'Admin One' });
  await createUser({ username: 'STU001', role: 'student' });
  const event = await createEvent(admin, { name: 'Admin Activity Event' });
  await getModels().AuditLog.create({
    actorId: admin._id,
    actorName: 'Admin One',
    actorRole: 'admin',
    action: 'event_created',
    targetEventId: event._id,
    eventName: event.name,
    detail: 'Created event.',
  });

  const adminLogin = await login('ADM001');
  const response = await adminLogin.agent.get('/api/admin/audit-log/?search=Admin%20Activity');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body[0].eventName, event.name);
  assert.equal(response.body[0].actor, 'Admin One');

  const studentClient = await login('STU001');
  const denied = await studentClient.agent.get('/api/admin/audit-log/');
  assert.equal(denied.status, 403);
});

test('creating an event as an admin records the actor, event, and time', async () => {
  const { user: admin } = await createUser({ username: 'ADM001', role: 'admin', name: 'Admin One' });
  const client = await login('ADM001');
  const date = new Date(Date.now() + minutes(60 * 24)).toISOString().slice(0, 10);

  const created = await send(client.agent, 'post', '/api/admin/events/', {
    name: 'Admin-Created Audit Event',
    description: 'Activity log verification',
    date,
    start: '09:00',
    end: '10:00',
    cutoff: '09:15',
    venue: 'Audit Test Hall',
    audience: 'all',
    method: 'qr',
    status: 'published',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const entry = await getModels().AuditLog.findOne({
    action: 'event_created',
    targetEventId: created.body.id,
  }).lean();
  assert.ok(entry);
  assert.equal(String(entry.actorId), String(admin._id));
  assert.equal(entry.actorName, 'Admin One');
  assert.equal(entry.actorRole, 'admin');
  assert.equal(entry.eventName, 'Admin-Created Audit Event');
  assert.ok(entry.createdAt instanceof Date);

  const log = await client.agent.get('/api/admin/audit-log/?action=event_created');
  assert.equal(log.status, 200, JSON.stringify(log.body));
  assert.ok(log.body.some(activity => activity.eventId === created.body.id && activity.actor === 'Admin One'));
});

test('sending an announcement is recorded and visible in the activity log', async () => {
  await createUser({ username: 'ADM001', role: 'admin', name: 'Admin One' });
  const client = await login('ADM001');

  const response = await send(client.agent, 'post', '/api/admin/announcements/', {
    title: 'Schedule update',
    message: 'The event schedule has changed.',
    audience: 'all',
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));

  const entry = await getModels().AuditLog.findOne({ action: 'announcement_created' }).lean();
  assert.ok(entry);
  assert.equal(entry.actorName, 'Admin One');
  assert.match(entry.detail, /Schedule update/);
  assert.match(entry.detail, /all users/);

  const log = await client.agent.get('/api/admin/audit-log/?action=announcement_created');
  assert.equal(log.status, 200, JSON.stringify(log.body));
  assert.equal(log.body[0].actor, 'Admin One');
});

test('downloading an attendance report records the admin and rejects invalid report types', async () => {
  const { user } = await createUser({ username: 'ADM001', role: 'admin', name: 'Admin One' });
  const client = await login('ADM001');

  const invalid = await send(client.agent, 'post', '/api/admin/reports/export-log/', { reportType: 'all' });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.equal(await getModels().AuditLog.countDocuments({ action: 'report_exported' }), 0);

  const exported = await send(client.agent, 'post', '/api/admin/reports/export-log/', { reportType: 'student' });
  assert.equal(exported.status, 204, JSON.stringify(exported.body));

  const entry = await getModels().AuditLog.findOne({ action: 'report_exported' }).lean();
  assert.ok(entry);
  assert.equal(String(entry.actorId), String(user._id));
  assert.equal(entry.actorName, 'Admin One');
  assert.equal(entry.actorRole, 'admin');
  assert.match(entry.detail, /student attendance report/);
  assert.ok(entry.createdAt instanceof Date);
});
