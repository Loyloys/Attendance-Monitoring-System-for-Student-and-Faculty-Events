// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('backend recovery during frontend startup', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not permanently cache an unavailable backend health check', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('backend restarting'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'ok',
        environment: 'development',
        deploymentLabel: '',
        csrfCookieName: 'csrftoken',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { loadEnvironment } = await import('../src/data/eventApi');

    await expect(loadEnvironment()).resolves.toMatchObject({ environment: 'unknown' });
    await expect(loadEnvironment()).resolves.toMatchObject({ environment: 'development' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries safe GET requests after a transient backend connection failure', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('backend restarting'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        enabled: false,
        available: true,
        configured: false,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { eventApi } = await import('../src/data/eventApi');

    const result = eventApi.recaptchaSettings();
    await vi.advanceTimersByTimeAsync(250);

    await expect(result).resolves.toEqual({ enabled: false, available: true, configured: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
