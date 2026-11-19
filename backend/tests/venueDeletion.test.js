import assert from 'node:assert/strict';
import test from 'node:test';
import { Event, EventAttendance, Venue } from '../src/models/index.js';
import { removeVenue } from '../src/services/venueService.js';

test('deleting a saved venue removes only that venue document', async (t) => {
  const savedVenue = {
    _id: 'venue-1',
    revision: 3,
    name: 'North Hall',
    note: '',
    latitude: 10,
    longitude: 123,
    radiusMeters: 80,
    defaultRequiredAttendanceMinutes: null,
    isolatedTestRecord: false,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
  };
  const findById = t.mock.method(Venue, 'findById', async () => savedVenue);
  const venueDelete = t.mock.method(Venue, 'deleteOne', async () => ({ deletedCount: 1 }));
  const eventDelete = t.mock.method(Event, 'deleteMany', async () => ({ deletedCount: 0 }));
  const attendanceDelete = t.mock.method(EventAttendance, 'deleteMany', async () => ({ deletedCount: 0 }));

  const deleted = await removeVenue('venue-1', 3);

  assert.equal(deleted.id, 'venue-1');
  assert.equal(findById.mock.callCount(), 1);
  assert.equal(venueDelete.mock.callCount(), 1);
  assert.deepEqual(venueDelete.mock.calls[0].arguments[0], { _id: 'venue-1', revision: 3 });
  assert.equal(eventDelete.mock.callCount(), 0);
  assert.equal(attendanceDelete.mock.callCount(), 0);
});
