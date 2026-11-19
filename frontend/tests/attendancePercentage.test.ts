import { describe, expect, it } from 'vitest';
import { getAttendancePercentage, type AdminState } from '../src/data/adminStore.ts';

describe('attendance percentage', () => {
  it('counts duration attendance only after qualification', () => {
    const state = {
      users: [{ id: 'student-1', role: 'Student', department: 'IT' }],
      events: [
        { id: 'duration-event', requiredForAttendance: true, status: 'Ongoing', audience: 'All', department: '' },
        { id: 'absent-event', requiredForAttendance: true, status: 'Completed', audience: 'All', department: '' },
      ],
      attendance: [
        { eventId: 'duration-event', personId: 'student-1', status: 'Present', qualification: 'Pending' },
        { eventId: 'absent-event', personId: 'student-1', status: 'Absent', qualification: 'Absent' },
      ],
    } as AdminState;

    expect(getAttendancePercentage('student-1', 'Student', state)).toBe(0);

    state.attendance[0].qualification = 'Present';
    expect(getAttendancePercentage('student-1', 'Student', state)).toBe(50);
  });
});
