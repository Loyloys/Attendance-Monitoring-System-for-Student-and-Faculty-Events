// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventApi, RateLimitError } from '../src/data/eventApi';

const mockFetch = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...Object.fromEntries(new Headers(headers).entries()) },
  });
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestJson rate-limit errors', () => {
  it('uses Retry-After before the JSON body and creates a typed 429 error', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(429, {
      detail: 'Too many requests. Try again shortly.',
      retryAfterSeconds: 8,
    }, { 'Retry-After': '3' }));

    const error = await eventApi.health().catch(value => value);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({
      status: 429,
      retryAfterSeconds: 3,
      message: 'Too many requests. Try again in 3 seconds.',
    });
  });

  it('falls back to retryAfterSeconds in the response body', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(429, {
      detail: 'Too many requests. Try again shortly.',
      retryAfterSeconds: 4,
    }));

    await expect(eventApi.health()).rejects.toMatchObject({
      name: 'RateLimitError',
      retryAfterSeconds: 4,
      message: 'Too many requests. Try again in 4 seconds.',
    });
  });

  it('handles a fail-closed 503 from its existing header/body retry value without replaying it', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(503, {
      detail: 'Service temporarily unavailable. Please try again shortly.',
      retryAfterSeconds: 5,
    }, { 'Retry-After': '5' }));

    const error = await eventApi.health().catch(value => value);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({
      status: 503,
      retryAfterSeconds: 5,
      message: 'Service temporarily unavailable. Try again in 5 seconds.',
      payload: { detail: 'Service temporarily unavailable. Please try again shortly.' },
    });
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('does not retry a non-idempotent registration after a 429', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(200, {
        environment: 'test',
        csrfCookieName: 'csrftoken',
      }))
      .mockResolvedValueOnce(jsonResponse(200, { csrfToken: 'csrf-token' }))
      .mockResolvedValueOnce(jsonResponse(429, {
        detail: 'Too many requests. Try again shortly.',
        retryAfterSeconds: 6,
      }, { 'Retry-After': '6' }));

    await expect(eventApi.register('event-1')).rejects.toBeInstanceOf(RateLimitError);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockFetch.mock.calls[0][0]).toContain('/api/v1/health/');
    expect(mockFetch.mock.calls[1][0]).toContain('/auth/csrf/');
    expect(mockFetch.mock.calls[2][0]).toContain('/events/event-1/registrations/');
  });

  it('preserves a specific 503 backend error when no retry interval is provided', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(503, {
        detail: 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.',
      }))
      .mockResolvedValueOnce(jsonResponse(503, {
        detail: 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.',
      }))
      .mockResolvedValueOnce(jsonResponse(503, {
        detail: 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.',
      }));

    const error = await eventApi.health().catch(value => value);
    expect(error).not.toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({
      name: 'ApiError',
      status: 503,
      message: 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.',
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
