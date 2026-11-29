import { useEffect, useRef, useState } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export type Coordinate = { latitude: number; longitude: number };

const VENUE_ZOOM = 17;
const DEFAULT_ZOOM = 1;
const DEFAULT_CENTER: [number, number] = [0, 0];
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '© OpenStreetMap contributors';

type MapVenuePickerProps = {
  venue?: Coordinate;
  enabled?: boolean;
};

export default function MapVenuePicker({ venue, enabled = true }: MapVenuePickerProps) {
  const mapElement = useRef<HTMLDivElement>(null);
  const [mapState, setMapState] = useState<{
    locationKey: string;
    status: 'loading' | 'ready' | 'error';
    message: string;
  }>({ locationKey: '', status: 'loading', message: '' });
  const latitude = venue?.latitude;
  const longitude = venue?.longitude;
  const locationKey = `${enabled}:${latitude}:${longitude}`;
  const status = mapState.locationKey === locationKey ? mapState.status : 'loading';
  const message = mapState.locationKey === locationKey ? mapState.message : '';

  useEffect(() => {
    if (!enabled || !mapElement.current) return;

    const hasConfirmedLocation = latitude !== undefined && longitude !== undefined;

    const map = L.map(mapElement.current, {
      center: hasConfirmedLocation ? [latitude, longitude] : DEFAULT_CENTER,
      zoom: hasConfirmedLocation ? VENUE_ZOOM : DEFAULT_ZOOM,
      attributionControl: true,
      zoomControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
    });
    const tileLayer = L.tileLayer(TILE_URL, {
      attribution: TILE_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(map);
    tileLayer.on('tileerror', () => {
      setMapState({
        locationKey,
        status: 'error',
        message: 'Map tiles could not load. The preview remains read-only.',
      });
    });
    if (hasConfirmedLocation) {
      L.marker([latitude, longitude], {
        draggable: false,
        interactive: false,
        keyboard: false,
      }).addTo(map);
    }

    const readyTimeout = window.setTimeout(() => {
      setMapState(current => current.locationKey === locationKey && current.status !== 'loading'
        ? current
        : { locationKey, status: 'ready', message: '' });
    }, 0);

    return () => {
      window.clearTimeout(readyTimeout);
      map.off();
      map.remove();
    };
  }, [enabled, latitude, locationKey, longitude]);

  const hasConfirmedLocation = latitude !== undefined && longitude !== undefined;

  return (
    <section
      className="sm:col-span-2 rounded-xl border border-[#E2E3DF] bg-[#FAF9F5] p-3"
      aria-label={hasConfirmedLocation ? 'Read-only location preview' : 'Event location preview'}
      data-testid="map-venue-picker"
    >
      <h3 className="text-sm font-semibold text-[#10203B]">
        {hasConfirmedLocation ? 'Confirmed event location' : 'Event location preview'}
      </h3>
      {hasConfirmedLocation ? (
        <dl className="my-3 grid gap-2 rounded-lg border border-[#E2E3DF] bg-white p-3 text-xs text-[#334155] sm:grid-cols-2">
          <div><dt className="inline font-semibold">Latitude: </dt><dd className="inline" data-testid="venue-coordinate-latitude">{latitude}</dd></div>
          <div><dt className="inline font-semibold">Longitude: </dt><dd className="inline" data-testid="venue-coordinate-longitude">{longitude}</dd></div>
        </dl>
      ) : (
        <p className="my-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-800" data-testid="map-location-required">
          This is a general map preview, not the event location. Get your location first with “Use my current location”, then confirm it to show the venue.
        </p>
      )}
      {!enabled ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900" data-testid="map-preview-disabled">
          The read-only map preview is disabled in Admin Settings.
          {hasConfirmedLocation && ' These coordinates came from the confirmed GPS reading.'}
        </p>
      ) : (
        <>
          <div
            ref={mapElement}
            className="h-64 w-full rounded-lg"
            aria-label="Read-only venue map"
            data-testid="venue-map"
          />
          {status !== 'ready' && (
            <p
              role={status === 'error' ? 'alert' : 'status'}
              className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"
              data-testid="map-status-message"
            >
              {message || 'Loading map preview…'}
            </p>
          )}
        </>
      )}
    </section>
  );
}
