import { describe, expect, it } from 'vitest';
import { eventDateTimeInputToIso, isoToEventDateTimeInput } from '../src/utils/eventTime';

describe('registration deadline event-time conversion', () => {
  it('round-trips midnight in Manila without shifting the day or time', () => {
    const instant = eventDateTimeInputToIso('2026-11-09T00:00');

    expect(instant).toBe('2026-11-08T16:00:00.000Z');
    expect(isoToEventDateTimeInput(instant!)).toBe('2026-11-09T00:00');
  });

  it('round-trips an afternoon deadline in Manila', () => {
    const instant = eventDateTimeInputToIso('2026-11-09T16:35');

    expect(instant).toBe('2026-11-09T08:35:00.000Z');
    expect(isoToEventDateTimeInput(instant!)).toBe('2026-11-09T16:35');
  });

  it('returns null for a blank deadline and rejects invalid values', () => {
    expect(eventDateTimeInputToIso('')).toBeNull();
    expect(() => eventDateTimeInputToIso('2026-02-30T00:00')).toThrow(RangeError);
  });
});
