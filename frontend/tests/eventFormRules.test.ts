import { describe, expect, it } from 'vitest';
import {
  findActiveEventNameDuplicate,
  hasCompleteFreshVenueLocation,
  savedVenueSelection,
} from '../src/utils/eventFormRules';

describe('saved venue event form rules', () => {
  it('uses only the saved venue name and clears prior location and fence values', () => {
    const savedVenue = {
      name: 'North Hall',
      latitude: 10,
      longitude: 123,
      radiusMeters: 80,
      note: 'Old campus location',
      default_required_attendance_minutes: 60,
    };
    const currentForm = {
      name: 'Orientation',
      venueLatitude: 1,
      venueLongitude: 2,
      venueRadiusMeters: 50,
      geofenceType: 'polygon' as const,
      geofencePolygon: [{ latitude: 1, longitude: 2 }],
      requiredAttendanceMinutes: '45',
    };
    expect({ ...currentForm, ...savedVenueSelection(savedVenue.name) }).toEqual({
      name: 'Orientation',
      venue: 'North Hall',
      venueLatitude: undefined,
      venueLongitude: undefined,
      venueRadiusMeters: undefined,
      geofenceType: 'circle',
      geofencePolygon: [],
      requiresFreshVenueLocation: true,
      requiredAttendanceMinutes: '45',
    });
  });

  it('requires valid fresh coordinates and a radius after selecting a saved venue', () => {
    expect(hasCompleteFreshVenueLocation({})).toBe(false);
    expect(hasCompleteFreshVenueLocation({
      venueLatitude: 10,
      venueLongitude: 123,
    })).toBe(false);
    expect(hasCompleteFreshVenueLocation({
      venueLatitude: 10,
      venueLongitude: 123,
      venueRadiusMeters: 80,
    })).toBe(true);
    expect(hasCompleteFreshVenueLocation({
      venueLatitude: 91,
      venueLongitude: 123,
      venueRadiusMeters: 80,
    })).toBe(false);
  });

  it('matches active event names after trimming and ignoring case only', () => {
    const events = [
      { id: 'upcoming', name: '  Winter Festival ', status: 'Approved' },
      { id: 'past', name: 'WINTER FESTIVAL', status: 'Completed' },
      { id: 'cancelled', name: 'WINTER FESTIVAL', status: 'Cancelled' },
      { id: 'archived', name: 'WINTER FESTIVAL', status: 'Approved', archivedAt: '2025-01-01' },
    ];

    expect(findActiveEventNameDuplicate('winter festival', events)?.id).toBe('upcoming');
    expect(findActiveEventNameDuplicate('winter festival', events, 'upcoming')).toBeUndefined();
    expect(findActiveEventNameDuplicate('other event', events)).toBeUndefined();
  });
});
