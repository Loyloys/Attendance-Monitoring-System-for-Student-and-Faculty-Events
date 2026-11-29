// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as L from 'leaflet';
import MapVenuePicker from '../src/components/admin/MapVenuePicker';

type LeafletMock = {
  map: ReturnType<typeof vi.fn>;
  marker: ReturnType<typeof vi.fn>;
  tileLayer: ReturnType<typeof vi.fn>;
  __fireTileError: () => void;
};

const leafletMock = L as unknown as LeafletMock;

vi.mock('leaflet', () => {
  const tileErrorHandler = { current: null as (() => void) | null };
  const mapStub = {
    off: vi.fn(),
    remove: vi.fn(),
  };
  const markerStub = {
    addTo: vi.fn(() => markerStub),
  };
  const tileLayerStub = {
    addTo: vi.fn(() => tileLayerStub),
    on: vi.fn((event: string, handler: () => void) => {
      if (event === 'tileerror') tileErrorHandler.current = handler;
      return tileLayerStub;
    }),
  };

  return {
    map: vi.fn(() => mapStub),
    marker: vi.fn(() => markerStub),
    tileLayer: vi.fn(() => tileLayerStub),
    __fireTileError: vi.fn(() => tileErrorHandler.current?.()),
  };
});

describe('read-only MapVenuePicker preview', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('shows a neutral map without a marker before GPS confirmation', () => {
    render(<MapVenuePicker />);

    expect(screen.getByTestId('map-location-required')).toHaveTextContent('Get your location first');
    expect(screen.getByTestId('venue-map')).toBeInTheDocument();
    expect(leafletMock.map).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ center: [0, 0], zoom: 1, dragging: false }),
    );
    expect(leafletMock.tileLayer).toHaveBeenCalled();
    expect(leafletMock.marker).not.toHaveBeenCalled();
  });

  it('centres a non-interactive map and marker on the exact confirmed coordinates', async () => {
    const venue = { latitude: 14.599512, longitude: 120.984221 };
    render(<MapVenuePicker venue={venue} />);

    expect(screen.getByTestId('venue-coordinate-latitude')).toHaveTextContent('14.599512');
    expect(screen.getByTestId('venue-coordinate-longitude')).toHaveTextContent('120.984221');
    expect(leafletMock.map).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({
        center: [venue.latitude, venue.longitude],
        dragging: false,
        touchZoom: false,
        scrollWheelZoom: false,
        doubleClickZoom: false,
        boxZoom: false,
        keyboard: false,
      }),
    );
    expect(leafletMock.marker).toHaveBeenCalledWith(
      [venue.latitude, venue.longitude],
      expect.objectContaining({ draggable: false, interactive: false, keyboard: false }),
    );
    await waitFor(() => expect(screen.queryByTestId('map-status-message')).not.toBeInTheDocument());
  });

  it('shows a map error without replacing or changing the confirmed coordinates', () => {
    const venue = { latitude: 14.6, longitude: 121.0 };
    render(<MapVenuePicker venue={venue} />);

    act(() => leafletMock.__fireTileError());

    expect(screen.getByRole('alert')).toHaveTextContent('Map tiles could not load');
    expect(screen.getByTestId('venue-coordinate-latitude')).toHaveTextContent('14.6');
    expect(screen.getByTestId('venue-coordinate-longitude')).toHaveTextContent('121');
  });

  it('still displays coordinates when the map preview is disabled in settings', () => {
    render(<MapVenuePicker venue={{ latitude: 14.6, longitude: 121 }} enabled={false} />);

    expect(screen.getByTestId('map-preview-disabled')).toBeInTheDocument();
    expect(screen.getByTestId('venue-coordinate-latitude')).toHaveTextContent('14.6');
    expect(leafletMock.map).not.toHaveBeenCalled();
  });
});
