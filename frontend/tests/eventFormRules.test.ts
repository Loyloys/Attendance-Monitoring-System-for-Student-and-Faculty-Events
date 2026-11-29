import { describe, expect, it } from 'vitest';
import {
  confirmedVenueCoordinates,
  findActiveEventNameDuplicate,
  hasCompleteFreshVenueLocation,
  savedVenueSelection,
} from '../src/utils/eventFormRules';

describe('saved venue event form rules', () => {
  it('reuses only the saved venue name and preserves the event fence settings', () => {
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
      venueRadiusMeters: 50,
      geofenceType: 'polygon' as const,
      geofencePolygon: [{ latitude: 1, longitude: 2 }],
      requiredAttendanceMinutes: '45',
    };
    expect({ ...currentForm, ...savedVenueSelection(savedVenue.name) }).toEqual({
      name: 'Orientation',
      venue: 'North Hall',
      venueRadiusMeters: 50,
      geofenceType: 'polygon',
      geofencePolygon: [{ latitude: 1, longitude: 2 }],
      requiresFreshVenueLocation: true,
      requiredAttendanceMinutes: '45',
    });
  });

  it('only provides event coordinates from an explicitly confirmed location', () => {
    expect(confirmedVenueCoordinates(null)).toEqual({});
    expect(confirmedVenueCoordinates({ latitude: 14.6, longitude: 121.0 })).toEqual({
      venueLatitude: 14.6,
      venueLongitude: 121.0,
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
