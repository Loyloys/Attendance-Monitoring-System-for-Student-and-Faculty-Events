// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Login from '../src/auth/Login';

declare global {
  interface Window {
    grecaptcha?: {
      ready: (callback: () => void) => void;
      render: (element: HTMLElement, options: { sitekey: string }) => number;
      getResponse?: (widgetId?: number) => string;
      reset?: (widgetId?: number) => void;
    };
  }
}

// Mock AuthContext
vi.mock('../src/context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

// Mock eventApi
vi.mock('../src/data/eventApi', () => ({
  eventApi: {
    googleConfig: vi.fn(),
    recaptchaSettings: vi.fn(),
  },
}));

import { useAuth } from '../src/context/AuthContext';
import { eventApi } from '../src/data/eventApi';

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockRecaptchaSettings = eventApi.recaptchaSettings as ReturnType<typeof vi.fn>;
const mockGoogleConfig = eventApi.googleConfig as ReturnType<typeof vi.fn>;

const mockLogin = vi.fn();

function recaptchaStatus(
  enabled: boolean,
  configured = true,
  siteKey = 'test-site-key',
) {
  return {
    enabled,
    available: true,
    configured,
    secretConfigured: configured,
    overridden: Boolean(siteKey),
    siteKey,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete window.grecaptcha;
  mockUseAuth.mockReturnValue({
    login: mockLogin,
    loginWithGoogle: vi.fn(),
    user: null,
    isAuthenticated: false,
    isOwner: vi.fn(),
    refreshSession: vi.fn(),
    updateUser: vi.fn(),
    logout: vi.fn(),
  });
  // Google config always returns usable config so the login page can render.
  mockGoogleConfig.mockResolvedValue({
    configurationAvailable: true,
    enabled: true,
    clientId: 'test-client-id',
    mode: 'institutional',
    settingAvailable: true,
    settingEnabled: true,
    clientIdPresent: true,
    policy: 'open',
  });
  // Default: reCAPTCHA disabled
  mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(false));
  mockLogin.mockResolvedValue({ id: 'user1', role: 'student', name: 'Test User' });
});

afterEach(() => {
  cleanup();
  document.querySelectorAll('script[data-recaptcha-script]').forEach(script => script.remove());
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <Login />
    </MemoryRouter>
  );
}

async function fillAndSubmit(identifier = 'testuser', password = 'password123') {
  const identifierInput = screen.getByRole('textbox', { name: /email, id, or username/i });
  const passwordInput = screen.getByPlaceholderText('Enter your application password');
  const submitButton = screen.getByRole('button', { name: /sign in/i });

  fireEvent.change(identifierInput, { target: { value: identifier } });
  fireEvent.change(passwordInput, { target: { value: password } });
  fireEvent.click(submitButton);
}

describe('Login reCAPTCHA', () => {
  it('does not show the account request link', () => {
    renderLogin();

    expect(screen.queryByText(/need an account/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /request one separately/i })).not.toBeInTheDocument();
  });

  it('explains backend and database connectivity when Google sign-in setup fails', async () => {
    mockGoogleConfig.mockRejectedValue(new Error('Service temporarily unavailable.'));

    renderLogin();

    expect(await screen.findByText(/backend is unavailable or cannot reach its database/i)).toBeInTheDocument();
  });

  it('hides the reCAPTCHA checkbox when disabled', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(false));

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.queryByTestId('g-recaptcha')).not.toBeInTheDocument();
    expect(screen.queryByText(/g-recaptcha/i)).not.toBeInTheDocument();
  });

  it('shows the reCAPTCHA checkbox when enabled, configured, and site key is loaded', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true));

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    // The g-recaptcha div should be present
    expect(
      screen.getByTestId('g-recaptcha') ?? document.querySelector('.g-recaptcha')
    ).toBeInTheDocument();
    expect(screen.getByTestId('g-recaptcha')).toHaveClass('g-recaptcha');
  });

  it('does not allow password login when enabled reCAPTCHA is not fully configured', async () => {
    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', '');
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true, false, ''));

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.queryByTestId('g-recaptcha')).not.toBeInTheDocument();
    expect(screen.getByText(/reCAPTCHA is not fully configured/i)).toBeInTheDocument();

    await fillAndSubmit();
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it('does not allow password login when the settings API fails', async () => {
    mockRecaptchaSettings.mockRejectedValue(new Error('Server unavailable'));

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.getByText(/could not confirm the recaptcha setting/i)).toBeInTheDocument();
    await fillAndSubmit();
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it('recovers password sign-in when the backend returns after a restart', async () => {
    vi.useFakeTimers();
    mockRecaptchaSettings
      .mockRejectedValueOnce(new Error('Server unavailable'))
      .mockResolvedValueOnce(recaptchaStatus(false));

    renderLogin();

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/could not confirm the recaptcha setting/i)).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.queryByText(/could not confirm the recaptcha setting/i)).not.toBeInTheDocument();

    await fillAndSubmit();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mockLogin).toHaveBeenCalledWith('testuser', 'password123', undefined);
  });

  it('does not show a disabled state when the settings response is unavailable', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true));

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.getByTestId('g-recaptcha') ?? document.querySelector('.g-recaptcha')).toBeInTheDocument();
  });

  it('blocks login when reCAPTCHA is enabled, configured, and no token is provided', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true));
    // Simulate grecaptcha not having a token
    window.grecaptcha = {
      ready: (callback: () => void) => callback(),
      render: () => 0,
      getResponse: () => '',
      reset: vi.fn(),
    };

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    // Wait for the reCAPTCHA settings to load (recaptchaLoading -> false)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });

    await fillAndSubmit();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(mockLogin).not.toHaveBeenCalled();
    expect(screen.getByText(/please complete the recaptcha before signing in/i)).toBeInTheDocument();
  });

  it('allows login when reCAPTCHA is disabled without a token', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(false));
    delete window.grecaptcha;

    renderLogin();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    // Wait for the reCAPTCHA settings to load (recaptchaLoading -> false)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });

    await fillAndSubmit();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(mockLogin).toHaveBeenCalledWith('testuser', 'password123', undefined);
  });

  it('shows a rate-limit countdown and re-enables sign-in when it ends', async () => {
    vi.useFakeTimers();
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(false));
    mockLogin.mockRejectedValueOnce(Object.assign(
      new Error('Too many requests. Try again in 2 seconds.'),
      { name: 'RateLimitError', status: 429, retryAfterSeconds: 2 },
    ));

    renderLogin();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await fillAndSubmit();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const submit = screen.getByRole('button', { name: /try again in 2 seconds/i });
    expect(submit).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Too many requests. Try again in 2 seconds.');

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Too many requests. Try again in 1 second.');
    expect(submit).toBeDisabled();

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeEnabled();
  });

  it('shows the backend reCAPTCHA configuration message for a non-retryable 503', async () => {
    const recaptchaError = 'Google rejected the configured reCAPTCHA keys (invalid-keys). Check the site key and its matching backend secret, then retry.';
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true));
    mockLogin.mockRejectedValueOnce(Object.assign(new Error(recaptchaError), { status: 503 }));
    window.grecaptcha = {
      ready: callback => callback(),
      render: vi.fn(() => 0),
      getResponse: () => 'fresh-test-token',
      reset: vi.fn(),
    };

    renderLogin();
    await waitFor(() => expect(window.grecaptcha?.render).toHaveBeenCalledOnce());
    await fillAndSubmit();

    expect(await screen.findByRole('alert')).toHaveTextContent(recaptchaError);
    expect(screen.queryByText(/service temporarily unavailable/i)).not.toBeInTheDocument();
  });

  it('uses the frontend site-key fallback when no Admin override is saved', async () => {
    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', 'frontend-site-key');
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true, true, ''));
    window.grecaptcha = {
      ready: (callback: () => void) => callback(),
      render: vi.fn((_element: HTMLElement, options: { sitekey: string }) => {
        expect(options.sitekey).toBe('frontend-site-key');
        return 0;
      }),
    };

    renderLogin();
    await waitFor(() => expect(window.grecaptcha?.render).toHaveBeenCalledOnce());
  });

  it('uses the saved Admin site-key override instead of the frontend fallback', async () => {
    vi.stubEnv('VITE_RECAPTCHA_SITE_KEY', 'old-frontend-site-key');
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true, true, 'admin-saved-site-key'));
    window.grecaptcha = {
      ready: (callback: () => void) => callback(),
      render: vi.fn((_element: HTMLElement, options: { sitekey: string }) => {
        expect(options.sitekey).toBe('admin-saved-site-key');
        return 0;
      }),
    };

    renderLogin();
    await waitFor(() => expect(window.grecaptcha?.render).toHaveBeenCalledOnce());
  });

  it('submits a token from the single active site key without a pair selector', async () => {
    mockRecaptchaSettings.mockResolvedValue(recaptchaStatus(true));
    window.grecaptcha = {
      ready: callback => callback(),
      render: vi.fn((_element, options) => {
        expect(options.sitekey).toBe('test-site-key');
        return 0;
      }),
      getResponse: () => 'verified-test-token',
    };

    renderLogin();
    await waitFor(() => expect(window.grecaptcha?.render).toHaveBeenCalledOnce());
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    await fillAndSubmit();
    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith(
      'testuser',
      'password123',
      'verified-test-token',
    ));
  });
});