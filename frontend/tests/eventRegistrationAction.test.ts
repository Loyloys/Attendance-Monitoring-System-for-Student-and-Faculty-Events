import { describe, expect, it } from 'vitest';
import { canShowRegistrationAction } from '../src/utils/eventLabels';

const requiredEvent = {
  registration_required: true,
  registration_status: 'required' as const,
  can_register: false,
  registration_deadline: '2099-01-01T00:00:00.000Z',
  registration_unavailable_reason: null,
  status: 'upcoming' as const,
};

describe('registration action availability', () => {
  it('offers registration to students and faculty when an upcoming required event has no closure reason', () => {
    expect(canShowRegistrationAction(requiredEvent, 'student')).toBe(true);
    expect(canShowRegistrationAction(requiredEvent, 'faculty')).toBe(true);
  });

  it('does not offer registration to admins or after the deadline', () => {
    expect(canShowRegistrationAction(requiredEvent, 'admin')).toBe(false);
    expect(canShowRegistrationAction({ ...requiredEvent, can_register: true }, 'admin')).toBe(false);
    expect(canShowRegistrationAction({
      ...requiredEvent,
      registration_deadline: '2000-01-01T00:00:00.000Z',
    }, 'student')).toBe(false);
  });

  it('respects registered and server-reported closed states', () => {
    expect(canShowRegistrationAction({
      ...requiredEvent,
      registration_status: 'registered',
      can_register: true,
    }, 'student')).toBe(false);
    expect(canShowRegistrationAction({
      ...requiredEvent,
      registration_unavailable_reason: 'Registration closed.',
    }, 'student')).toBe(false);
  });
});
