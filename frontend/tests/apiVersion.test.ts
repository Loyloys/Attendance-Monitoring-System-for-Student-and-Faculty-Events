// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn<typeof fetch>();

function healthResponse() {
  return new Response(JSON.stringify({
    status: 'ok',
    apiVersion: 'v1',
    environment: 'test',
    deploymentLabel: '',
    csrfCookieName: 'csrftoken',
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.resetModules();
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('versioned API root', () => {
  it('uses the single configurable root for API requests and the raw health fetch', async () => {
    vi.stubEnv('VITE_API_ROOT', '/custom-api/');
    mockFetch.mockResolvedValue(healthResponse());
    const { eventApi, loadEnvironment } = await import('../src/data/eventApi');

    await eventApi.health();
    await loadEnvironment();

    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      '/custom-api/health/',
      '/custom-api/health/',
    ]);
  });

  it('defaults to the v1 prefix', async () => {
    vi.stubEnv('VITE_API_ROOT', '');
    mockFetch.mockResolvedValue(healthResponse());
    const { eventApi } = await import('../src/data/eventApi');

    await eventApi.health();

    expect(mockFetch).toHaveBeenCalledWith('/api/v1/health/', expect.any(Object));
  });
});
