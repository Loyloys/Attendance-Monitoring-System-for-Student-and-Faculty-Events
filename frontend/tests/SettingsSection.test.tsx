// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsSection from '../src/pages/admin/SettingsSection';

// Mock the eventApi settings methods
vi.mock('../src/data/eventApi', () => ({
  eventApi: {
    googleOAuthSettings: vi.fn(),
    googleConfig: vi.fn(),
    updateGoogleOAuthSettings: vi.fn(),
    googleClientIdSettings: vi.fn(),
    updateGoogleClientId: vi.fn(),
    resetGoogleClientId: vi.fn(),
    verifyGoogleCredentials: vi.fn(),
    recaptchaSettings: vi.fn(),
    updateRecaptchaSettings: vi.fn(),
    mapPickerSettings: vi.fn(),
    updateMapPickerSettings: vi.fn(),
    googleCalendarStatus: vi.fn(),
    googleCalendarSettings: vi.fn(),
    updateGoogleCalendarSettings: vi.fn(),
    googleCalendarAuthorizeUrl: vi.fn(),
    googleDriveSettings: vi.fn(),
    updateGoogleDriveSettings: vi.fn(),
    resetGoogleDriveSettings: vi.fn(),
    googleDriveAuthorizeUrl: vi.fn(),
    pushNotificationSettings: vi.fn(),
    updatePushNotificationSettings: vi.fn(),
    saveFirebaseWebConfig: vi.fn(),
    resetFirebaseWebConfig: vi.fn(),
    verifyAdminSettingsPin: vi.fn(),
    sendAdminSettingsEmailCode: vi.fn(),
    verifyAdminSettingsEmailCode: vi.fn(),
    integrationStatuses: vi.fn(),
    validateIntegration: vi.fn(),
    validateIntegrationDraft: vi.fn(),
    validateAllIntegrations: vi.fn(),
  },
}));

import { eventApi } from '../src/data/eventApi';
import { serializeFirebaseWebConfig } from '../src/data/firebaseWebConfig';

const mockGoogleOAuthSettings = eventApi.googleOAuthSettings as ReturnType<typeof vi.fn>;
const mockGoogleConfig = eventApi.googleConfig as ReturnType<typeof vi.fn>;
const mockUpdateGoogleOAuthSettings = eventApi.updateGoogleOAuthSettings as ReturnType<typeof vi.fn>;
const mockGoogleClientIdSettings = eventApi.googleClientIdSettings as ReturnType<typeof vi.fn>;
const mockUpdateGoogleClientId = eventApi.updateGoogleClientId as ReturnType<typeof vi.fn>;
const mockResetGoogleClientId = eventApi.resetGoogleClientId as ReturnType<typeof vi.fn>;
const mockVerifyGoogleCredentials = eventApi.verifyGoogleCredentials as ReturnType<typeof vi.fn>;
const mockRecaptchaSettings = eventApi.recaptchaSettings as ReturnType<typeof vi.fn>;
const mockUpdateRecaptchaSettings = eventApi.updateRecaptchaSettings as ReturnType<typeof vi.fn>;
const mockMapPickerSettings = eventApi.mapPickerSettings as ReturnType<typeof vi.fn>;
const mockUpdateMapPickerSettings = eventApi.updateMapPickerSettings as ReturnType<typeof vi.fn>;
const mockGoogleCalendarStatus = eventApi.googleCalendarStatus as ReturnType<typeof vi.fn>;
const mockGoogleCalendarAuthorizeUrl = eventApi.googleCalendarAuthorizeUrl as ReturnType<typeof vi.fn>;
const mockUpdateGoogleCalendarSettings = eventApi.updateGoogleCalendarSettings as ReturnType<typeof vi.fn>;
const mockGoogleDriveSettings = eventApi.googleDriveSettings as ReturnType<typeof vi.fn>;
const mockUpdateGoogleDriveSettings = eventApi.updateGoogleDriveSettings as ReturnType<typeof vi.fn>;
const mockResetGoogleDriveSettings = eventApi.resetGoogleDriveSettings as ReturnType<typeof vi.fn>;
const mockGoogleDriveAuthorizeUrl = eventApi.googleDriveAuthorizeUrl as ReturnType<typeof vi.fn>;
const mockPushNotificationSettings = eventApi.pushNotificationSettings as ReturnType<typeof vi.fn>;
const mockUpdatePushNotificationSettings = eventApi.updatePushNotificationSettings as ReturnType<typeof vi.fn>;
const mockSaveFirebaseWebConfig = eventApi.saveFirebaseWebConfig as ReturnType<typeof vi.fn>;
const mockResetFirebaseWebConfig = eventApi.resetFirebaseWebConfig as ReturnType<typeof vi.fn>;
const mockVerifyAdminSettingsPin = eventApi.verifyAdminSettingsPin as ReturnType<typeof vi.fn>;
const mockSendAdminSettingsEmailCode = eventApi.sendAdminSettingsEmailCode as ReturnType<typeof vi.fn>;
const mockVerifyAdminSettingsEmailCode = eventApi.verifyAdminSettingsEmailCode as ReturnType<typeof vi.fn>;
const mockIntegrationStatuses = eventApi.integrationStatuses as ReturnType<typeof vi.fn>;
const mockValidateIntegration = eventApi.validateIntegration as ReturnType<typeof vi.fn>;
const mockValidateIntegrationDraft = eventApi.validateIntegrationDraft as ReturnType<typeof vi.fn>;
const mockValidateAllIntegrations = eventApi.validateAllIntegrations as ReturnType<typeof vi.fn>;

const firebaseWebConfig = {
  apiKey: 'AIzaSyTestFirebaseWebApiKey000000000',
  authDomain: 'attendance-test.firebaseapp.com',
  projectId: 'attendance-test',
  storageBucket: 'attendance-test.firebasestorage.app',
  messagingSenderId: '696332399690',
  appId: '1:696332399690:web:ccd6602a07a1978b4422b3',
  vapidKey: 'BFDmIchOfLp8j3oZ6drOef3so9oilBl8N8gMlHTdtizj9GTT9e8BMHuBy_mMpg8b2NtwisdIsFJZ6nNZW-aaNVQ',
};
const googleClientIds = {
  signin: '1234567890-signin.apps.googleusercontent.com',
  drive: '9876543210-drive.apps.googleusercontent.com',
  calendar: '2468013579-calendar.apps.googleusercontent.com',
};
const makeRecaptchaSettings = (enabled: boolean, siteKey = '', secretSource: 'admin' | 'env' | 'missing' = 'env') => ({
  enabled,
  available: true,
  configured: Boolean(siteKey),
  overridden: Boolean(siteKey),
  secretConfigured: secretSource !== 'missing',
  secretSource,
  siteKey,
});
let currentRecaptchaSettings = makeRecaptchaSettings(false, 'test-site-key');

beforeEach(() => {
  vi.clearAllMocks();
  mockVerifyAdminSettingsPin.mockResolvedValue({ verified: true });
  mockSendAdminSettingsEmailCode.mockResolvedValue({ sent: true });
  mockVerifyAdminSettingsEmailCode.mockResolvedValue({ verified: true });
  mockIntegrationStatuses.mockResolvedValue([]);
  mockValidateIntegration.mockImplementation(async (provider: string) => ({
    provider,
    status: 'VALID',
    configured: true,
    message: 'Provider check passed.',
    lastChecked: new Date().toISOString(),
    nextCheck: new Date(Date.now() + 60_000).toISOString(),
    troubleshooting: 'No action required.',
  }));
  mockValidateIntegrationDraft.mockImplementation(async (provider: string) => ({
    provider,
    status: provider === 'map_tiles' ? 'PENDING' : 'VALID',
    configured: provider !== 'map_tiles',
    message: provider === 'map_tiles'
      ? 'The current OpenStreetMap tile layer does not use this key; no provider check is available.'
      : 'Draft validation passed.',
    lastChecked: new Date().toISOString(),
    nextCheck: new Date(Date.now() + 60_000).toISOString(),
    troubleshooting: 'No action required.',
  }));
  mockValidateAllIntegrations.mockResolvedValue([
    'google_oauth',
    'google_calendar',
    'google_drive',
    'firebase_messaging',
    'recaptcha',
    'smtp',
    'mongodb',
  ].map(provider => ({
    provider,
    status: 'VALID',
    configured: true,
    message: 'Provider check passed.',
    lastChecked: new Date().toISOString(),
    nextCheck: new Date(Date.now() + 60_000).toISOString(),
    troubleshooting: 'No action required.',
  })));
  // Default: settings available and disabled
  mockGoogleOAuthSettings.mockResolvedValue({ enabled: false, available: true, configured: true });
  mockGoogleConfig.mockResolvedValue({ configurationAvailable: true, enabled: true, clientId: 'test-client-id', mode: 'institutional', settingAvailable: true, settingEnabled: true, clientIdPresent: true, policy: 'open' });
  mockUpdateGoogleOAuthSettings.mockResolvedValue({ enabled: false, available: true });
  mockGoogleClientIdSettings.mockImplementation(async (provider: keyof typeof googleClientIds) => ({
    provider, clientId: googleClientIds[provider], available: true, source: 'environment', overridden: false,
    ...(provider === 'signin' ? {} : { secretConfigured: true, secretSource: 'env' as const }),
  }));
  mockUpdateGoogleClientId.mockImplementation(async (
    provider: keyof typeof googleClientIds,
    clientId?: string,
    secretKey?: string,
  ) => ({
    provider,
    clientId: clientId ?? googleClientIds[provider],
    available: true,
    source: clientId ? 'admin' : 'environment',
    overridden: Boolean(clientId),
    ...(provider === 'signin' ? {} : {
      secretConfigured: secretKey === '' ? true : true,
      secretSource: secretKey === undefined ? 'env' : secretKey ? 'admin' : 'env',
    }),
  }));
  mockResetGoogleClientId.mockImplementation(async (provider: keyof typeof googleClientIds) => ({
    provider, clientId: googleClientIds[provider], available: true, source: 'environment', overridden: false,
    ...(provider === 'signin' ? {} : { secretConfigured: true, secretSource: 'env' as const }),
  }));
  mockVerifyGoogleCredentials.mockResolvedValue({
    outcome: 'accepted',
    message: 'Google accepted the client ID and secret. Google checks the redirect URI only when reconnecting.',
  });
  currentRecaptchaSettings = makeRecaptchaSettings(false, 'test-site-key');
  mockRecaptchaSettings.mockImplementation(async () => currentRecaptchaSettings);
  mockUpdateRecaptchaSettings.mockImplementation(async (enabled: boolean, siteKey = '', secretKey?: string) => {
    const secretSource = secretKey === undefined
      ? currentRecaptchaSettings.secretSource
      : secretKey ? 'admin' : 'env';
    currentRecaptchaSettings = makeRecaptchaSettings(enabled, siteKey, secretSource);
    return { enabled, available: true };
  });
  mockMapPickerSettings.mockResolvedValue({ enabled: false, available: true, tileProviderKeyConfigured: false });
  mockUpdateMapPickerSettings.mockImplementation(async (enabled: boolean, tileProviderApiKey?: string) => ({
    enabled,
    available: true,
    tileProviderKeyConfigured: Boolean(tileProviderApiKey),
  }));
  mockGoogleCalendarStatus.mockResolvedValue({ configured: true, calendarIdConfigured: true, connected: false, reconnectRequired: false, enabled: true, settingAvailable: true, missing: [] });
  mockUpdateGoogleCalendarSettings.mockResolvedValue({ enabled: false, available: true });
  mockGoogleCalendarAuthorizeUrl.mockReturnValue('/api/auth/google/calendar/authorize/');
  mockGoogleDriveSettings.mockResolvedValue({ configured: true, connected: false, reconnectRequired: false, enabled: false, settingAvailable: true, missing: [] });
  mockUpdateGoogleDriveSettings.mockImplementation(async (enabled: boolean) => ({
    configured: true, connected: false, reconnectRequired: false, enabled, settingAvailable: true, missing: [],
  }));
  mockResetGoogleDriveSettings.mockResolvedValue({ configured: true, connected: false, reconnectRequired: false, enabled: false, settingAvailable: true, missing: [] });
  mockGoogleDriveAuthorizeUrl.mockReturnValue('/api/auth/google/drive/authorize/');
  mockPushNotificationSettings.mockResolvedValue({
    enabled: false,
    available: true,
    configured: true,
    firebaseWebConfig: null,
    firebaseWebConfigConfigured: false,
    firebaseWebConfigAvailable: true,
  });
  mockUpdatePushNotificationSettings.mockImplementation(async (enabled: boolean) => ({ enabled, available: true, configured: true }));
  mockSaveFirebaseWebConfig.mockImplementation(async (config: typeof firebaseWebConfig) => ({
    enabled: false,
    available: true,
    configured: true,
    firebaseWebConfig: config,
    firebaseWebConfigConfigured: true,
    firebaseWebConfigAvailable: true,
  }));
  mockResetFirebaseWebConfig.mockResolvedValue({
    enabled: false,
    available: true,
    configured: true,
    firebaseWebConfig: null,
    firebaseWebConfigConfigured: false,
    firebaseWebConfigAvailable: true,
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

async function renderSettings() {
  render(<SettingsSection />);
  expect(screen.queryByText('Google OAuth')).not.toBeInTheDocument();
  expect(mockGoogleOAuthSettings).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Settings PIN'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

async function approveSettingsChange() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  if (!screen.queryByRole('dialog')) return;
  fireEvent.change(screen.getByLabelText('Email verification code'), { target: { value: '123456' } });
  fireEvent.submit(screen.getByRole('dialog'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

describe('SettingsSection', () => {
  it('requires the PIN before loading any settings', async () => {
    render(<SettingsSection />);
    expect(screen.getByLabelText('Settings PIN')).toBeInTheDocument();
    expect(mockGoogleOAuthSettings).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Settings PIN'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockVerifyAdminSettingsPin).toHaveBeenCalledWith('123456');
    expect(mockGoogleOAuthSettings).toHaveBeenCalledOnce();
  });

  it('requires email verification for PIN reset and keeps settings locked', async () => {
    mockVerifyAdminSettingsEmailCode.mockResolvedValue({
      verified: true,
      detail: 'Email verified. Set the new SU_PIN in the backend .env file and restart the backend.',
    });
    render(<SettingsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot or reset PIN?' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockSendAdminSettingsEmailCode).toHaveBeenCalledWith('pin_reset');
    fireEvent.change(screen.getByLabelText('Email verification code'), { target: { value: '123456' } });
    fireEvent.submit(screen.getByRole('dialog'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockVerifyAdminSettingsEmailCode).toHaveBeenCalledWith('pin_reset', '123456');
    expect(screen.getByRole('status')).toHaveTextContent('Set the new SU_PIN');
    expect(screen.getByLabelText('Settings PIN')).toBeInTheDocument();
    expect(mockGoogleOAuthSettings).not.toHaveBeenCalled();
  });

  it('loads and displays all settings including Google Calendar', async () => {
    mockRecaptchaSettings.mockResolvedValue(makeRecaptchaSettings(true, 'test-site-key'));
    mockMapPickerSettings.mockResolvedValue({ enabled: true, available: true });

    await renderSettings();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    // Google OAuth card
    expect(screen.getByText('Google OAuth')).toBeInTheDocument();
    // reCAPTCHA card
    expect(screen.getByText('reCAPTCHA on login')).toBeInTheDocument();
    // Map Picker card
    expect(screen.getByText('Leaflet venue map picker')).toBeInTheDocument();
    expect(screen.getByText('Google Calendar')).toBeInTheDocument();
    expect(screen.getByText('Google Drive attendance reports')).toBeInTheDocument();
    expect(screen.getByText('Firebase Cloud Messaging')).toBeInTheDocument();
    expect(screen.getByLabelText('Enable Firebase Cloud Messaging')).not.toBeChecked();
    expect(screen.getAllByText(/Authorization: Not connected/)).toHaveLength(2);
    expect(screen.getByLabelText('Enable Google Calendar')).toBeChecked();
    expect(screen.getByRole('link', { name: 'Connect Google Calendar' })).toHaveAttribute(
      'href',
      '/api/auth/google/calendar/authorize/',
    );

    // reCAPTCHA checkbox should be checked when enabled
    const recaptchaCheckbox = screen.getByLabelText('Enable reCAPTCHA on login');
    expect(recaptchaCheckbox).toBeChecked();

    // Map Picker checkbox should be checked when enabled
    const mapPickerCheckbox = screen.getByLabelText('Enable venue map picker');
    expect(mapPickerCheckbox).toBeChecked();
  });

  it('explains why a Google Calendar reconnect failed when the callback provides a safe reason', async () => {
    window.history.replaceState({}, '', '/admin/settings?googleCalendar=error&googleCalendarReason=client_configuration');

    await renderSettings();

    expect(screen.getByRole('status')).toHaveTextContent(
      'Confirm the saved Calendar client ID and GOOGLE_CALENDAR_CLIENT_SECRET belong to the same OAuth client.',
    );
    expect(window.location.search).toBe('');
  });

  it('opens API Health in an accessible modal and closes with Escape, restoring focus', async () => {
    await renderSettings();
    const trigger = screen.getByRole('button', { name: /API Health/ });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'API Health' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('Google reCAPTCHA')).toBeInTheDocument();
    expect(screen.getByText('Google Drive')).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    expect(screen.queryByRole('dialog', { name: 'API Health' })).not.toBeInTheDocument();
    expect(document.body.style.overflow).not.toBe('hidden');
    expect(trigger).toHaveFocus();
  });

  it('reuses the existing validation API methods from inside the modal', async () => {
    await renderSettings();
    fireEvent.click(screen.getByRole('button', { name: /API Health/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Validate All' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockValidateAllIntegrations).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent('7 passed');

    fireEvent.click(screen.getAllByRole('button', { name: 'Validate' })[0]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockValidateIntegration).toHaveBeenCalledWith('google_oauth');
    expect(screen.getAllByText('Provider check passed.').length).toBeGreaterThan(0);
  });

  it('persists the Admin Calendar enabled state without disconnecting it', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const calendarCheckbox = screen.getByLabelText('Enable Google Calendar');
    fireEvent.click(calendarCheckbox);
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateGoogleCalendarSettings).toHaveBeenCalledWith(false);
    expect(calendarCheckbox).not.toBeChecked();
    expect(screen.getByText(/tokens, and Calendar events were preserved/)).toBeInTheDocument();
  });

  it('explains how to configure the shared institutional Calendar when its ID is missing', async () => {
    mockGoogleCalendarStatus.mockResolvedValue({
      configured: true,
      calendarIdConfigured: false,
      connected: false,
      reconnectRequired: false,
      enabled: true,
      settingAvailable: true,
      missing: [],
    });

    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const configurationWarning = screen.getByRole('status');
    expect(configurationWarning).toHaveTextContent('GOOGLE_CALENDAR_ID');
    expect(configurationWarning).toHaveTextContent('@buksu.edu.ph');
    expect(configurationWarning).toHaveTextContent('not synced to an Admin’s private calendar');
  });

  it('enables and disables Google Drive report uploads', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const driveCheckbox = screen.getByLabelText('Enable Google Drive report uploads');
    expect(driveCheckbox).not.toBeChecked();
    expect(screen.getByRole('link', { name: 'Connect Google Drive' })).toHaveAttribute(
      'href',
      '/api/auth/google/drive/authorize/',
    );

    fireEvent.click(driveCheckbox);
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateGoogleDriveSettings).toHaveBeenCalledWith(true);
    expect(mockValidateIntegration).toHaveBeenCalledWith('google_drive');
    expect(driveCheckbox).toBeChecked();
    expect(screen.getByText(/uploads are enabled/)).toBeInTheDocument();

    fireEvent.click(driveCheckbox);
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateGoogleDriveSettings).toHaveBeenLastCalledWith(false);
    expect(driveCheckbox).not.toBeChecked();
  });

  it('resets Drive without affecting Calendar settings', async () => {
    mockGoogleDriveSettings.mockResolvedValue({ configured: true, connected: true, reconnectRequired: false, enabled: true, settingAvailable: true, missing: [] });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Reset / Disconnect Google Drive' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockResetGoogleDriveSettings).toHaveBeenCalledOnce();
    expect(mockValidateIntegration).toHaveBeenCalledWith('google_drive');
    expect(screen.getByLabelText('Enable Google Drive report uploads')).not.toBeChecked();
    expect(screen.getByText(/this Admin’s saved Drive authorization was removed/)).toBeInTheDocument();
    expect(mockUpdateGoogleCalendarSettings).not.toHaveBeenCalled();
  });

  it.each([
    {
      reason: 'access_denied',
      expected: 'The Google account declined access, or it is not allowed on the consent screen.',
    },
    {
      reason: 'client_configuration',
      expected: 'Google rejected the Drive client ID and secret.',
    },
    {
      reason: 'redirect_uri_mismatch',
      expected: 'Register the exact /api/auth/google/drive/callback/ URL (including the trailing slash)',
    },
    {
      reason: 'server_configuration',
      expected: 'A required server setting, such as the Drive secret, redirect URI, or encryption key, is missing.',
    },
    {
      reason: 'storage_error',
      expected: 'The saved Drive secret could not be decrypted.',
    },
    {
      reason: 'network',
      expected: 'This server could not reach Google during Drive authorization.',
    },
    {
      reason: 'session_expired',
      expected: 'Start the Drive reconnect again in this same browser.',
    },
    {
      reason: 'authorization_code',
      expected: 'Google could not exchange the authorization code.',
    },
    {
      reason: 'refresh_token_missing',
      expected: 'Google did not return a Drive refresh token.',
    },
    {
      reason: 'admin_session',
      expected: 'Your Admin session ended during Drive authorization.',
    },
    {
      reason: 'provider_rejected',
      expected: 'Check the consent screen, the drive.file scope, and that the Google Drive API is enabled',
    },
    {
      reason: 'unknown',
      expected: 'Google Drive reconnect failed for an unclassified reason.',
    },
    {
      reason: 'not_a_known_category',
      expected: 'Google Drive reconnect failed for an unclassified reason.',
    },
    {
      reason: 'invalid_client client_secret=must-not-render',
      expected: 'Google Drive reconnect failed for an unclassified reason.',
    },
  ])('shows a safe Drive authorization reason ($reason) and removes callback parameters', async ({ reason, expected }) => {
    window.history.replaceState(
      {},
      '',
      `/admin/settings?googleDrive=error&googleDriveReason=${encodeURIComponent(reason)}`,
    );
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/client_secret=must-not-render/);
    expect(screen.queryByRole('status', { name: /Google Drive authorization could not be completed/ })).not.toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it.each([
    ['server_configuration', 'A required server setting, such as the Calendar secret'],
    ['storage_error', 'The saved Calendar secret could not be decrypted'],
    ['network', 'This server could not reach Google during Calendar authorization'],
  ])('shows the Calendar %s authorization guidance', async (reason, expected) => {
    window.history.replaceState({}, '', `/admin/settings?googleCalendar=error&googleCalendarReason=${reason}`);
    await renderSettings();
    expect(screen.getByText(new RegExp(expected))).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('enables and disables Firebase Cloud Messaging from settings', async () => {
    mockPushNotificationSettings.mockResolvedValue({
      enabled: false,
      available: true,
      configured: true,
      firebaseWebConfig,
      firebaseWebConfigConfigured: true,
      firebaseWebConfigAvailable: true,
    });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const checkbox = screen.getByLabelText('Enable Firebase Cloud Messaging');
    fireEvent.click(checkbox);
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdatePushNotificationSettings).toHaveBeenCalledWith(true);
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/setting is enabled/)).toBeInTheDocument();

    fireEvent.click(checkbox);
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdatePushNotificationSettings).toHaveBeenLastCalledWith(false);
    expect(checkbox).not.toBeChecked();
  });

  it('saves masked Firebase web configuration and shows saved-state feedback', async () => {
    mockPushNotificationSettings.mockResolvedValue({
      enabled: false,
      available: true,
      configured: true,
      firebaseWebConfig,
      firebaseWebConfigConfigured: true,
      firebaseWebConfigAvailable: true,
    });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const configInput = screen.getByLabelText('Firebase Web Configuration');
    expect(configInput).toHaveAttribute('type', 'password');
    fireEvent.change(configInput, { target: { value: JSON.stringify(firebaseWebConfig) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Firebase web configuration' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockSaveFirebaseWebConfig).toHaveBeenCalledWith(firebaseWebConfig);
    expect(mockValidateIntegration).toHaveBeenCalledWith('firebase_messaging');
    expect(screen.getByText(/Firebase web configuration saved/)).toBeInTheDocument();
    expect(screen.getByText(/Firebase Cloud Messaging: VALID/)).toBeInTheDocument();
    expect(screen.getByText(/Firebase web configuration is saved/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Firebase (Web API key|project ID|messaging sender ID)/)).not.toBeInTheDocument();
  });

  it('keeps saved Firebase input after a failed health refresh and does not display raw errors', async () => {
    mockValidateIntegration.mockRejectedValue(new Error('private-health-error-value'));
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const configInput = screen.getByLabelText('Firebase Web Configuration');
    const configValue = JSON.stringify(firebaseWebConfig);
    fireEvent.change(configInput, { target: { value: configValue } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Firebase web configuration' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(configInput).toHaveValue(configValue);
    expect(screen.getByText(/Firebase Cloud Messaging: CONNECTION_ERROR/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('private-health-error-value');
  });

  it('validates required Firebase web configuration before saving', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.change(screen.getByLabelText('Firebase Web Configuration'), { target: { value: '{"apiKey":"incomplete"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Firebase web configuration' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The Firebase Web Configuration is missing the project ID.');
    expect(mockSaveFirebaseWebConfig).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Firebase Web Configuration'), { target: { value: '{"private_key":"not for the browser"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Firebase web configuration' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Do not paste Firebase service-account credentials');
    expect(mockSaveFirebaseWebConfig).not.toHaveBeenCalled();
  });

  it('resets Firebase web configuration to the frontend defaults', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Firebase web configuration to default' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockResetFirebaseWebConfig).toHaveBeenCalledOnce();
    expect(mockValidateIntegration).toHaveBeenCalledWith('firebase_messaging');
    expect(screen.getByLabelText('Firebase Web Configuration')).toHaveValue(serializeFirebaseWebConfig({
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
      vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY || '',
    }));
    expect(screen.getByText(/Firebase web configuration reset/)).toBeInTheDocument();
  });

  it('resets only FCM delivery and preserves the browser configuration', async () => {
    mockPushNotificationSettings.mockResolvedValue({
      enabled: true,
      available: true,
      configured: true,
      firebaseWebConfig,
      firebaseWebConfigConfigured: true,
      firebaseWebConfigAvailable: true,
    });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const configInput = screen.getByLabelText('Firebase Web Configuration');
    const savedConfig = (configInput as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Reset Firebase Cloud Messaging to default' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockUpdatePushNotificationSettings).toHaveBeenCalledWith(false);
    expect(mockResetFirebaseWebConfig).not.toHaveBeenCalled();
    expect(mockValidateIntegration).toHaveBeenCalledWith('firebase_messaging');
    expect(screen.getByLabelText('Enable Firebase Cloud Messaging')).not.toBeChecked();
    expect(configInput).toHaveValue(savedConfig);
  });

  it('saves and resets masked Google client IDs independently for each provider', async () => {
    mockUpdateGoogleOAuthSettings.mockResolvedValue({ enabled: true, available: true });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const overrides = {
      signin: '1111111111-admin-signin.apps.googleusercontent.com',
      drive: '2222222222-admin-drive.apps.googleusercontent.com',
      calendar: '3333333333-admin-calendar.apps.googleusercontent.com',
    };
    for (const provider of ['signin', 'drive', 'calendar'] as const) {
      const label = provider === 'signin' ? 'Google Sign-in' : `Google ${provider[0].toUpperCase()}${provider.slice(1)}`;
      const input = screen.getByLabelText(`${label} client ID`);
      expect(input).toHaveAttribute('type', 'password');
      fireEvent.change(input, { target: { value: overrides[provider] } });
      fireEvent.click(screen.getByRole('button', {
        name: provider === 'signin' ? `Save ${label} client ID` : `Save ${label} credentials`,
      }));
      await approveSettingsChange();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(mockUpdateGoogleClientId).toHaveBeenLastCalledWith(provider, overrides[provider]);
      expect(screen.queryByText(overrides[provider])).not.toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Reset Google Drive Client ID to .env default' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockResetGoogleClientId).toHaveBeenCalledOnce();
    expect(mockResetGoogleClientId).toHaveBeenCalledWith('drive');
    expect(screen.getByLabelText('Google Drive client ID')).toHaveValue(googleClientIds.drive);
    expect(screen.getByLabelText('Google Sign-in client ID')).toHaveValue(overrides.signin);
    expect(screen.getByLabelText('Google Calendar client ID')).toHaveValue(overrides.calendar);
    expect(mockUpdateGoogleOAuthSettings).not.toHaveBeenCalled();

    expect(screen.getByText(/CUSTOM_GOOGLE_CLIENT_ID/)).toBeInTheDocument();
    expect(screen.getByText(/GOOGLE_DRIVE_CLIENT_ID/)).toBeInTheDocument();
    expect(screen.getByText(/GOOGLE_CALENDAR_CLIENT_ID/)).toBeInTheDocument();
  });

  it('saves write-only Drive and Calendar secrets only when entered and supports removing them', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    for (const provider of ['drive', 'calendar'] as const) {
      const label = provider === 'drive' ? 'Google Drive' : 'Google Calendar';
      const secretInput = screen.getByLabelText(new RegExp(`${label} client secret`));
      expect(secretInput).toHaveAttribute('type', 'password');
      expect(secretInput).toHaveAttribute('autocomplete', 'new-password');
      expect(secretInput).toHaveValue('');
      expect(within(secretInput.closest('label') as HTMLLabelElement).getByText('From .env')).toBeInTheDocument();
      fireEvent.change(secretInput, { target: { value: `${provider}-admin-secret` } });
      fireEvent.click(screen.getByRole('button', { name: `Save ${label} credentials` }));
      await approveSettingsChange();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

      expect(mockUpdateGoogleClientId).toHaveBeenLastCalledWith(
        provider,
        undefined,
        `${provider}-admin-secret`,
      );
      expect(mockVerifyGoogleCredentials).toHaveBeenLastCalledWith(provider);
      expect(secretInput).toHaveValue('');
      expect(within(secretInput.closest('label') as HTMLLabelElement).getByText('Saved in Admin Settings')).toBeInTheDocument();
      expect(screen.queryByText(`${provider}-admin-secret`)).not.toBeInTheDocument();
    }

    for (const provider of ['drive', 'calendar'] as const) {
      const buttons = screen.getAllByRole('button', { name: 'Remove saved secret' });
      fireEvent.click(buttons[provider === 'drive' ? 1 : 0]);
      await approveSettingsChange();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(mockUpdateGoogleClientId).toHaveBeenLastCalledWith(provider, undefined, '');
      const label = provider === 'drive' ? 'Google Drive' : 'Google Calendar';
      expect(within(screen.getByLabelText(new RegExp(`${label} client secret`)).closest('label') as HTMLLabelElement)
        .getByText('From .env')).toBeInTheDocument();
      expect(mockVerifyGoogleCredentials).toHaveBeenCalledWith(provider);
    }
  });

  it('saves a changed Drive ID and secret together, then guides reconnect after Google accepts them', async () => {
    mockGoogleDriveSettings.mockResolvedValue({
      configured: true,
      connected: true,
      reconnectRequired: true,
      enabled: true,
      settingAvailable: true,
      missing: [],
    });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const newClientId = '1111111111-new-drive.apps.googleusercontent.com';
    fireEvent.change(screen.getByLabelText('Google Drive client ID'), { target: { value: newClientId } });
    fireEvent.change(screen.getByLabelText(/Google Drive client secret/), { target: { value: 'matching-drive-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Drive credentials' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockSendAdminSettingsEmailCode).toHaveBeenCalledTimes(1);
    expect(mockUpdateGoogleClientId).toHaveBeenCalledWith('drive', newClientId, 'matching-drive-secret');
    expect(mockVerifyGoogleCredentials).toHaveBeenCalledWith('drive');
    expect(screen.getByText(
      'Google accepted the new credentials. The existing authorization belongs to the previous client, so click Reconnect to authorize again.',
    )).toBeInTheDocument();
    expect(screen.getByLabelText(/Google Drive client secret/)).toHaveValue('');
    expect(within(screen.getByLabelText(/Google Drive client secret/).closest('label') as HTMLLabelElement)
      .getByText('Saved in Admin Settings')).toBeInTheDocument();
  });

  it('saves only a changed Client ID with a mismatch warning and supports a manual credential check', async () => {
    mockVerifyGoogleCredentials.mockResolvedValueOnce({
      outcome: 'rejected',
      message: 'Google rejected this client ID and secret: they do not belong to the same OAuth client.',
    });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const newClientId = '2222222222-new-drive.apps.googleusercontent.com';
    fireEvent.change(screen.getByLabelText('Google Drive client ID'), { target: { value: newClientId } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Drive credentials' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockUpdateGoogleClientId).toHaveBeenCalledWith('drive', newClientId);
    expect(screen.getByText(/Only the Client ID was changed/)).toBeInTheDocument();
    expect(screen.getByText(
      'Google rejected this client ID and secret: they do not belong to the same OAuth client.',
    )).toBeInTheDocument();

    mockVerifyGoogleCredentials.mockResolvedValueOnce({
      outcome: 'rejected',
      message: 'Google rejected this client ID and secret: they do not belong to the same OAuth client.',
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check client ID and secret with Google' })[1]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockVerifyGoogleCredentials).toHaveBeenLastCalledWith('drive');
    expect(screen.getAllByText(
      'Google rejected this client ID and secret: they do not belong to the same OAuth client.',
    ).length).toBeGreaterThan(0);
  });

  it('shows the effective missing-secret state and exposes an encryption-key save error', async () => {
    mockGoogleClientIdSettings.mockImplementation(async (provider: keyof typeof googleClientIds) => ({
      provider,
      clientId: googleClientIds[provider],
      available: true,
      source: 'environment',
      overridden: false,
      ...(provider === 'signin' ? {} : {
        secretConfigured: provider === 'calendar',
        secretSource: provider === 'calendar' ? 'admin' : 'missing',
      }),
    }));
    mockUpdateGoogleClientId.mockRejectedValueOnce(
      new Error('EVENT_QR_ENCRYPTION_KEY must be configured before a Google OAuth client secret can be saved.'),
    );
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(within(screen.getByLabelText(/Google Drive client secret/).closest('label') as HTMLLabelElement)
      .getByText('Not configured')).toBeInTheDocument();
    expect(within(screen.getByLabelText(/Google Calendar client secret/).closest('label') as HTMLLabelElement)
      .getByText('Saved in Admin Settings')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Google Drive client secret/), { target: { value: 'new-drive-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Drive credentials' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(screen.getByRole('alert')).toHaveTextContent('EVENT_QR_ENCRYPTION_KEY');
    expect(mockVerifyGoogleCredentials).not.toHaveBeenCalled();
  });

  it('keeps a Client ID editable after its initial settings request fails', async () => {
    mockGoogleClientIdSettings.mockRejectedValueOnce(new Error('Not found.'));
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const input = screen.getByLabelText('Google Sign-in client ID');
    expect(screen.getByRole('alert')).toHaveTextContent('running backend does not expose');
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: '4444444444-entered-signin.apps.googleusercontent.com' } });
    expect(input).toHaveValue('4444444444-entered-signin.apps.googleusercontent.com');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Sign-in client ID' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockUpdateGoogleClientId).toHaveBeenCalledWith(
      'signin',
      '4444444444-entered-signin.apps.googleusercontent.com',
    );
  });

  it('prevalidates a draft Client ID, allows pending with a warning, and reuses the result on save', async () => {
    mockValidateIntegrationDraft.mockResolvedValue({
      provider: 'google_oauth',
      status: 'PENDING',
      configured: true,
      message: 'A real Google sign-in is required to verify this Client ID.',
      lastChecked: new Date().toISOString(),
      nextCheck: new Date(Date.now() + 60_000).toISOString(),
      troubleshooting: 'Complete a real sign-in after applying.',
    });
    await renderSettings();
    const clientId = '4444444444-entered-signin.apps.googleusercontent.com';
    fireEvent.change(screen.getByLabelText('Google Sign-in client ID'), { target: { value: clientId } });
    fireEvent.click(screen.getByRole('button', { name: 'Validate Google Sign-in client ID' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockValidateIntegrationDraft).toHaveBeenCalledWith('google_oauth', { clientId });
    expect(screen.getByText(/Validation: PENDING/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Sign-in client ID' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockValidateIntegrationDraft).toHaveBeenCalledOnce();
    expect(mockUpdateGoogleClientId).toHaveBeenCalledWith('signin', clientId);
    expect(screen.getByText(/Draft validation pending/)).toBeInTheDocument();
  });

  it('blocks applying a draft Client ID when validation reports invalid', async () => {
    mockValidateIntegrationDraft.mockResolvedValue({
      provider: 'google_oauth',
      status: 'INVALID',
      configured: false,
      message: 'The Google OAuth Client ID has an invalid format.',
      lastChecked: new Date().toISOString(),
      nextCheck: new Date(Date.now() + 60_000).toISOString(),
      troubleshooting: 'Use a web application Client ID.',
    });
    await renderSettings();
    fireEvent.change(screen.getByLabelText('Google Sign-in client ID'), { target: { value: 'invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Google Sign-in client ID' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Validation failed');
    expect(mockSendAdminSettingsEmailCode).not.toHaveBeenCalled();
    expect(mockUpdateGoogleClientId).not.toHaveBeenCalled();
  });

  it('keeps provider authorization readiness independent in Settings', async () => {
    mockGoogleDriveSettings.mockResolvedValue({
      configured: true, connected: false, reconnectRequired: true, enabled: true, settingAvailable: true, missing: [],
    });
    mockGoogleCalendarStatus.mockResolvedValue({
      configured: true, connected: true, reconnectRequired: false, enabled: true, settingAvailable: true, missing: [],
    });
    mockIntegrationStatuses.mockResolvedValue([
      { provider: 'google_oauth', status: 'PENDING', configured: true, message: 'Sign-in unverified.' },
      { provider: 'google_calendar', status: 'VALID', configured: true, message: 'Calendar verified.' },
      { provider: 'google_drive', status: 'EXPIRED', configured: true, message: 'Drive reconnect needed.' },
    ]);

    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByText(/Authorization verification:/)).toBeInTheDocument();
    expect(screen.getByText(/Authorization: Verified/)).toBeInTheDocument();
    expect(screen.getAllByText(/Authorization: Reconnect required/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Reconnect Google Drive' })).toBeInTheDocument();
  });

  it('saves reCAPTCHA enabled state', async () => {
    mockRecaptchaSettings.mockResolvedValue(makeRecaptchaSettings(false, 'test-site-key'));
    mockUpdateRecaptchaSettings.mockResolvedValue({ enabled: true, available: true });

    await renderSettings();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    const recaptchaCheckbox = screen.getByLabelText('Enable reCAPTCHA on login');
    expect(recaptchaCheckbox).not.toBeChecked();

    fireEvent.click(recaptchaCheckbox);
    await approveSettingsChange();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(mockUpdateRecaptchaSettings).toHaveBeenCalledWith(true, 'test-site-key');
    expect(recaptchaCheckbox).toBeChecked();
  });

  it('saves the reCAPTCHA site key', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByText(/Secret presence does not prove the pair is valid/)).toBeInTheDocument();
    expect(screen.getAllByText('Configured (.env)')).toHaveLength(1);
    const siteKeyInput = screen.getByLabelText('reCAPTCHA site key');
    fireEvent.change(siteKeyInput, { target: { value: 'test-public-site-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateRecaptchaSettings).toHaveBeenCalledWith(false, 'test-public-site-key');
    expect(screen.getByText(/reCAPTCHA site key saved/)).toBeInTheDocument();
    expect(mockValidateIntegration).toHaveBeenCalledWith('recaptcha');
  });

  it('keeps the Admin secret write-only and sends it only when entered', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const secretInput = screen.getByLabelText('reCAPTCHA secret key');
    expect(secretInput).toHaveAttribute('type', 'password');
    expect(secretInput).toHaveAttribute('autocomplete', 'new-password');
    expect(secretInput).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateRecaptchaSettings).toHaveBeenCalledWith(false, 'test-site-key');

    fireEvent.change(secretInput, { target: { value: 'new-admin-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateRecaptchaSettings).toHaveBeenLastCalledWith(false, 'test-site-key', 'new-admin-secret');
    expect(secretInput).toHaveValue('');
    expect(screen.getByText('Configured (admin)')).toBeInTheDocument();
    expect(screen.queryByText('new-admin-secret')).not.toBeInTheDocument();
  });

  it('removes the saved Admin secret and falls back to the environment badge', async () => {
    currentRecaptchaSettings = makeRecaptchaSettings(false, 'test-site-key', 'admin');
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByText('Configured (admin)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved secret' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockUpdateRecaptchaSettings).toHaveBeenLastCalledWith(false, 'test-site-key', '');
    expect(screen.getAllByText('Configured (.env)')).toHaveLength(1);
  });

  it('warns when changing the site key without any configured secret', async () => {
    currentRecaptchaSettings = makeRecaptchaSettings(false, 'test-site-key', 'missing');
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.change(screen.getByLabelText('reCAPTCHA site key'), { target: { value: 'new-site-key' } });
    expect(screen.getByText(/Changing the site key without its matching secret may cause login verification to fail/)).toBeInTheDocument();
  });

  it('validates the current site-key draft without claiming that the secret pair is verified', async () => {
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Validate site key' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockValidateIntegrationDraft).toHaveBeenCalledWith('recaptcha', { siteKey: 'test-site-key' });
  });

  it('keeps an invalid reCAPTCHA key available for correction and reports the provider result', async () => {
    mockValidateIntegration.mockImplementation(async (provider: string) => ({
      provider,
      status: provider === 'recaptcha' ? 'INVALID' : 'VALID',
      configured: true,
      message: provider === 'recaptcha' ? 'Google rejected the configuration.' : 'Provider check passed.',
      lastChecked: new Date().toISOString(),
      nextCheck: new Date(Date.now() + 60_000).toISOString(),
      troubleshooting: 'Check the provider configuration.',
    }));

    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const input = screen.getByLabelText('reCAPTCHA site key');
    fireEvent.change(input, { target: { value: 'changed-public-site-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(input).toHaveValue('changed-public-site-key');
    const notice = screen.getByText(/reCAPTCHA: INVALID/).closest('[role="status"]');
    expect(notice).toHaveClass('bg-amber-50');
  });

  it('resets the Admin override to the frontend default without disabling reCAPTCHA', async () => {
    currentRecaptchaSettings = makeRecaptchaSettings(true, 'test-site-key');
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.getByLabelText('reCAPTCHA site key')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateRecaptchaSettings).toHaveBeenCalledWith(true, '');
    expect(mockValidateIntegration).toHaveBeenCalledWith('recaptcha');
    expect(screen.getByLabelText('Enable reCAPTCHA on login')).toBeChecked();
    expect(screen.getByLabelText('reCAPTCHA site key')).toHaveValue(import.meta.env.VITE_RECAPTCHA_SITE_KEY || '');
    expect(screen.getByText(/Admin site-key override was removed/)).toBeInTheDocument();
  });

  it('disables reCAPTCHA checkbox when backend keys missing', async () => {
    mockRecaptchaSettings.mockResolvedValue({ enabled: false, available: false });

    await renderSettings();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    const recaptchaCheckbox = screen.getByLabelText('Enable reCAPTCHA on login');
    expect(recaptchaCheckbox).toBeDisabled();
  });

  it('saves map picker enabled state', async () => {
    mockMapPickerSettings.mockResolvedValue({ enabled: false, available: true });
    mockUpdateMapPickerSettings.mockResolvedValue({ enabled: true, available: true });

    await renderSettings();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    const mapPickerCheckbox = screen.getByLabelText('Enable venue map picker');
    expect(mapPickerCheckbox).not.toBeChecked();

    fireEvent.click(mapPickerCheckbox);
    await approveSettingsChange();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(mockUpdateMapPickerSettings).toHaveBeenCalledWith(true);
    expect(mapPickerCheckbox).toBeChecked();
  });

  it('resets the venue map picker to its hidden default', async () => {
    mockMapPickerSettings.mockResolvedValue({ enabled: true, available: true, tileProviderKeyConfigured: true });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.click(screen.getByRole('button', { name: 'Reset venue map picker to default' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mockUpdateMapPickerSettings).toHaveBeenCalledWith(false, '');
    expect(screen.getByLabelText('Enable venue map picker')).not.toBeChecked();
    expect(screen.getByLabelText('Tile provider API key')).toHaveValue('');
    expect(screen.getByText(/Venue map picker was reset to its default hidden state/)).toBeInTheDocument();
  });

  it('saves a masked tile provider key without loading the saved value back', async () => {
    mockMapPickerSettings.mockResolvedValue({ enabled: true, available: true, tileProviderKeyConfigured: true });
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const apiKeyInput = screen.getByLabelText('Tile provider API key');
    expect(apiKeyInput).toHaveAttribute('type', 'password');
    expect(apiKeyInput).toHaveValue('');
    fireEvent.change(apiKeyInput, { target: { value: 'test-map-provider-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tile provider key' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(mockUpdateMapPickerSettings).toHaveBeenCalledWith(true, 'test-map-provider-key');
    expect(apiKeyInput).toHaveValue('test-map-provider-key');
    const notice = screen.getByText(/Tile provider API key saved securely/).closest('[role="status"]');
    expect(notice).toHaveTextContent('no provider check');
    expect(notice).not.toHaveTextContent('test-map-provider-key');
  });

  it('shows an error when the tile provider key cannot be saved', async () => {
    mockUpdateMapPickerSettings.mockRejectedValue(new Error('Secure key storage is unavailable.'));
    await renderSettings();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const apiKeyInput = screen.getByLabelText('Tile provider API key');
    fireEvent.change(apiKeyInput, { target: { value: 'test-map-provider-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tile provider key' }));
    await approveSettingsChange();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    expect(screen.getByRole('alert')).toHaveTextContent('Secure key storage is unavailable.');
    expect(apiKeyInput).toHaveValue('test-map-provider-key');
  });

  it('shows error state when reCAPTCHA load fails', async () => {
    mockRecaptchaSettings.mockRejectedValue(new Error('Server unavailable'));

    await renderSettings();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(screen.getByText(/Server unavailable/)).toBeInTheDocument();
  });
});