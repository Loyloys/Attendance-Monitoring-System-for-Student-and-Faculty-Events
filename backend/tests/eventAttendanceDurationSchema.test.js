import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import EventAttendance from '../src/models/EventAttendance.js';

test('attendance records accept the maximum configured event duration', () => {
  const record = new EventAttendance({
    _id: 1,
    eventId: 'duration-limit-test',
    attendeeId: new mongoose.Types.ObjectId(),
    status: 'present',
    method: 'qr',
    requiredAttendanceMinutes: 24 * 60,
  });

  assert.equal(record.validateSync(), undefined);
});

test('attendance records reject durations above the event-settings limit', () => {
  const record = new EventAttendance({
    _id: 1,
    eventId: 'duration-limit-test',
    attendeeId: new mongoose.Types.ObjectId(),
    status: 'present',
    method: 'qr',
    requiredAttendanceMinutes: 24 * 60 + 1,
  });

  assert.ok(record.validateSync()?.errors.requiredAttendanceMinutes);
});
