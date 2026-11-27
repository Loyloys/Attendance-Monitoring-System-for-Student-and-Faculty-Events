import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeEventContext } from '../src/services/eventSerializer.js';

test('required registration is offered to faculty and gates their check-in', () => {
  const now = new Date();
  const event = {
    _id: 'faculty-registration-event',
    name: 'Faculty registration event',
    startsAt: new Date(now.getTime() + 60 * 60_000),
    endsAt: new Date(now.getTime() + 120 * 60_000),
    checkInOpensAt: new Date(now.getTime() - 30 * 60_000),
    checkInClosesAt: new Date(now.getTime() + 60 * 60_000),
    lateCutoff: new Date(now.getTime() + 75 * 60_000),
    venue: 'Innovation Hall',
    audience: 'faculty',
    attendanceMethod: 'qr',
    status: 'published',
    registrationRequired: true,
  };
  const facultyContext = {
    userRole: 'faculty',
    eventAllows: true,
    status: 'upcoming',
    now,
  };

  const unregistered = serializeEventContext(event, facultyContext);
  assert.equal(unregistered.registration_status, 'required');
  assert.equal(unregistered.can_register, true);
  assert.equal(unregistered.can_check_in, false);

  const registered = serializeEventContext(event, {
    ...facultyContext,
    registration: { status: 'registered' },
  });
  assert.equal(registered.registration_status, 'registered');
  assert.equal(registered.can_register, false);
  assert.equal(registered.can_check_in, true);
});
