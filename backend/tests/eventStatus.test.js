import assert from 'node:assert/strict';
import test from 'node:test';
import {
  eventStatusLabel,
  resolveEventStatusForWrite,
} from '../src/utils/events.js';
import { serializeAdminEvent } from '../src/services/eventSerializer.js';

test('new events default to published and reject invalid or cancelled create statuses', () => {
  assert.equal(resolveEventStatusForWrite(undefined, null, true), 'published');
  assert.equal(resolveEventStatusForWrite('published', null, true), 'published');
  assert.throws(() => resolveEventStatusForWrite('cancelled', null, true));

  for (const status of ['Approved', 'Ongoing', 'Completed', 'pending']) {
    assert.throws(() => resolveEventStatusForWrite(status, null, true));
    assert.throws(() => resolveEventStatusForWrite(status, 'published', false));
  }
});

test('updates preserve a cancelled status unless explicitly changed to published', () => {
  assert.equal(resolveEventStatusForWrite(undefined, 'cancelled'), 'cancelled');
  assert.equal(resolveEventStatusForWrite('cancelled', 'published'), 'cancelled');
  assert.equal(resolveEventStatusForWrite('published', 'cancelled'), 'published');
});

test('derived labels use inclusive start/end boundaries', () => {
  const startsAt = new Date('2026-06-10T10:00:00.000Z');
  const endsAt = new Date('2026-06-10T12:00:00.000Z');
  const event = {
    _id: 'event-1',
    name: 'Orientation',
    venue: 'Test Hall',
    audience: 'all',
    attendanceMethod: 'qr',
    status: 'published',
    registrationRequired: false,
    requiredForAttendance: false,
    startsAt,
    endsAt,
    lateCutoff: startsAt,
  };

  assert.equal(eventStatusLabel(event, new Date(startsAt.getTime() - 1)), 'Approved');
  assert.equal(serializeAdminEvent(event, null, new Date(startsAt.getTime() - 1)).status, 'Approved');
  assert.equal(serializeAdminEvent(event, null, startsAt).status, 'Ongoing');
  assert.equal(serializeAdminEvent(event, null, endsAt).status, 'Ongoing');
  assert.equal(serializeAdminEvent(event, null, new Date(endsAt.getTime() + 1)).status, 'Completed');
});

test('scheduled times never change a cancelled event label', () => {
  const now = new Date('2026-06-10T11:00:00.000Z');
  const futureCancelledEvent = {
    status: 'cancelled',
    startsAt: new Date('2026-06-10T12:00:00.000Z'),
    endsAt: new Date('2026-06-10T13:00:00.000Z'),
  };
  const pastCancelledEvent = {
    status: 'cancelled',
    startsAt: new Date('2026-06-10T08:00:00.000Z'),
    endsAt: new Date('2026-06-10T10:00:00.000Z'),
  };
  assert.equal(eventStatusLabel(futureCancelledEvent, now), 'Cancelled');
  assert.equal(eventStatusLabel(pastCancelledEvent, now), 'Cancelled');
  assert.equal(serializeAdminEvent({
    ...futureCancelledEvent,
    _id: 'event-2',
    name: 'Cancelled event',
    venue: 'Test Hall',
    audience: 'all',
    attendanceMethod: 'qr',
    lateCutoff: futureCancelledEvent.startsAt,
  }, null, now).status, 'Cancelled');
});
