export type SavedVenueSelection = {
  venue: string;
  venueLatitude: undefined;
  venueLongitude: undefined;
  venueRadiusMeters: undefined;
  geofenceType: 'circle';
  geofencePolygon: [];
  requiresFreshVenueLocation: true;
};

export function savedVenueSelection(name: string): SavedVenueSelection {
  return {
    venue: name,
    venueLatitude: undefined,
    venueLongitude: undefined,
    venueRadiusMeters: undefined,
    geofenceType: 'circle',
    geofencePolygon: [],
    requiresFreshVenueLocation: true,
  };
}

export function hasCompleteFreshVenueLocation(location: {
  venueLatitude?: number;
  venueLongitude?: number;
  venueRadiusMeters?: number;
}): boolean {
  return Number.isFinite(location.venueLatitude)
    && location.venueLatitude! >= -90
    && location.venueLatitude! <= 90
    && Number.isFinite(location.venueLongitude)
    && location.venueLongitude! >= -180
    && location.venueLongitude! <= 180
    && Number.isFinite(location.venueRadiusMeters)
    && location.venueRadiusMeters! > 0
    && location.venueRadiusMeters! <= 100_000;
}

export type EventNameCandidate = {
  id: string;
  name: string;
  status: string;
  archivedAt?: string | null;
};

export function findActiveEventNameDuplicate(
  name: string,
  events: EventNameCandidate[],
  excludeId?: string,
): EventNameCandidate | undefined {
  const normalizedName = name.trim().toLowerCase();
  if (!normalizedName) return undefined;
  return events.find(event => event.id !== excludeId
    && !event.archivedAt
    && event.status !== 'Cancelled'
    && event.status !== 'Completed'
    && event.name.trim().toLowerCase() === normalizedName);
}
