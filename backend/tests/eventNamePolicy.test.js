import assert from 'node:assert/strict';
import test from 'node:test';
import { assertEventNameAvailable } from '../src/utils/eventNamePolicy.js';

const now = new Date('2025-03-01T12:00:00.000Z');

test('rejects a matching upcoming or ongoing event regardless of case and surrounding whitespace', () => {
  assert.throws(
    () => assertEventNameAvailable(' spring fair ', [{
      _id: 'existing',
      name: 'Spring Fair',
      status: 'published',
      archivedAt: null,
      endsAt: new Date('2025-03-01T13:00:00.000Z'),
    }], { now }),
    /event named "Spring Fair" already exists/i,
  );
});

test('past, cancelled, archived, and the event being edited do not block a name', () => {
  const events = [
    { _id: 'past', name: 'Spring Fair', status: 'published', archivedAt: null, endsAt: new Date('2025-03-01T11:59:00.000Z') },
    { _id: 'cancelled', name: 'Spring Fair', status: 'cancelled', archivedAt: null, endsAt: new Date('2025-03-01T13:00:00.000Z') },
    { _id: 'archived', name: 'Spring Fair', status: 'published', archivedAt: new Date('2025-02-01T00:00:00.000Z'), endsAt: new Date('2025-03-01T13:00:00.000Z') },
  ];

  assert.doesNotThrow(() => assertEventNameAvailable('spring fair', events, { now }));
  assert.doesNotThrow(() => assertEventNameAvailable('spring fair', [{
    _id: 'same',
    name: 'Spring Fair',
    status: 'published',
    archivedAt: null,
    endsAt: new Date('2025-03-01T13:00:00.000Z'),
  }], { now, excludeId: 'same' }));
});
