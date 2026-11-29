import { useCallback, useEffect, useRef, useState } from 'react';
import {
  eventApi,
  type FirebaseWebConfig,
  type IntegrationDraftConfiguration,
  type IntegrationDraftProvider,
  type IntegrationDraftValidationResult,
  type GoogleClientIdProvider,
  type GoogleCredentialVerificationResult,
  type IntegrationProvider,
  type IntegrationStatus,
} from '../../data/eventApi';
import { parseFirebaseWebConfig, serializeFirebaseWebConfig } from '../../data/firebaseWebConfig';

const defaultFirebaseWebConfig: FirebaseWebConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
  vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY || '',
};
const integrationCards: Array<{ provider: IntegrationProvider; name: string }> = [
  { provider: 'google_oauth', name: 'Google OAuth' },
  { provider: 'google_calendar', name: 'Google Calendar' },
  { provider: 'google_drive', name: 'Google Drive' },
  { provider: 'firebase_messaging', name: 'Firebase Cloud Messaging' },
  { provider: 'recaptcha', name: 'Google reCAPTCHA' },
  { provider: 'smtp', name: 'SMTP Email' },
  { provider: 'mongodb', name: 'MongoDB' },
];
const googleClientIdProviders: GoogleClientIdProvider[] = ['signin', 'drive', 'calendar'];
const googleClientIdLabels: Record<GoogleClientIdProvider, string> = {
  signin: 'Google Sign-in',
  drive: 'Google Drive',
  calendar: 'Google Calendar',
};
const calendarAuthorizationFailureMessages: Record<string, string> = {
  access_denied: 'Google authorization was declined or cancelled. Restart reconnect and approve Calendar access.',
  redirect_uri_mismatch: 'Google rejected the callback URL. Register the exact backend /api/auth/google/calendar/callback/ URL on this OAuth client.',
  client_configuration: 'Google rejected the OAuth client credentials. Confirm the saved Calendar client ID and GOOGLE_CALENDAR_CLIENT_SECRET belong to the same OAuth client.',
  server_configuration: 'A required server setting, such as the Calendar secret, redirect URI, or encryption key, is missing. Check the backend configuration.',
  storage_error: 'The saved Calendar secret could not be decrypted. EVENT_QR_ENCRYPTION_KEY may have changed; re-save the secret in Admin Settings.',
  network: 'This server could not reach Google during Calendar authorization. Check connectivity and retry.',
  session_expired: 'The OAuth session was not found. Start reconnect again in this same browser.',
  authorization_code: 'Google could not exchange the authorization code. Retry; if it persists, check the callback URL and OAuth client configuration.',
  refresh_token_missing: 'Google did not return a refresh token. Revoke this app’s access in your Google Account, then reconnect and grant consent.',
  admin_session: 'Your Admin session ended during authorization. Sign in again, then start reconnect.',
  provider_rejected: 'Google did not complete authorization. Check the consent-screen setup and Calendar API configuration.',
  unknown: 'Reconnect failed. Check the backend log for the safe OAuth failure category.',
};
const driveAuthorizationFailureMessages: Record<string, string> = {
  access_denied: 'The Google account declined access, or it is not allowed on the consent screen. Add it as a Test user if the app is in Testing mode, then reconnect.',
  redirect_uri_mismatch: 'Google rejected the callback URL. Register the exact /api/auth/google/drive/callback/ URL (including the trailing slash) on this OAuth client.',
  client_configuration: 'Google rejected the Drive client ID and secret. Save the secret that belongs to this client ID in Admin Settings, or configure the matching GOOGLE_DRIVE_CLIENT_SECRET.',
  server_configuration: 'A required server setting, such as the Drive secret, redirect URI, or encryption key, is missing. Check the backend configuration.',
  storage_error: 'The saved Drive secret could not be decrypted. EVENT_QR_ENCRYPTION_KEY may have changed; re-save the secret in Admin Settings.',
  network: 'This server could not reach Google during Drive authorization. Check connectivity and retry.',
  session_expired: 'The OAuth session was not found. Start the Drive reconnect again in this same browser.',
  authorization_code: 'Google could not exchange the authorization code. Retry; if it persists, check the callback URL and Drive client configuration.',
  refresh_token_missing: 'Google did not return a Drive refresh token. Revoke this app’s access in your Google Account, then reconnect and grant Drive access.',
  admin_session: 'Your Admin session ended during Drive authorization. Sign in again, then start reconnect.',
  provider_rejected: 'Google did not complete authorization. Check the consent screen, the drive.file scope, and that the Google Drive API is enabled in the project that owns this client.',
  unknown: 'Google Drive reconnect failed for an unclassified reason. Retry; if it persists, ask an administrator to check the backend log.',
};
function draftValidationKey(provider: IntegrationDraftProvider, draft: IntegrationDraftConfiguration) {
  return `${provider}:${JSON.stringify(draft)}`;
}

function preApplyValidationNotice(result: IntegrationDraftValidationResult) {
  return result.status === 'VALID'
    ? 'Draft validation passed before applying.'
    : `Draft validation ${result.status.replaceAll('_', ' ').toLowerCase()}: ${result.message}`;
}

function googleClientIdRequestError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  return /not found|404/i.test(message)
    ? 'The running backend does not expose the Client ID settings route. Reload the backend, then retry.'
    : message;
}

function googleCredentialVerificationNotice(
  result: GoogleCredentialVerificationResult,
  reconnectRequired: boolean,
) {
  if (result.outcome === 'accepted' && reconnectRequired) {
    return 'Google accepted the new credentials. The existing authorization belongs to the previous client, so click Reconnect to authorize again.';
  }
  if (result.outcome === 'not_configured' && result.missing?.length) {
    return `${result.message} Missing: ${result.missing.join(', ')}.`;
  }
  return result.message;
}

function GoogleClientIdField({
  provider,
  value,
  source,
  secretSource,
  secretDraft,
  credentialCheckMessage,
  verifyingCredentials,
  loading,
  saving,
  error,
  notice,
  onChange,
  onSecretChange,
  onSave,
  onValidate,
  onReset,
  onRemoveSecret,
  onVerifyCredentials,
  onRetry,
  validation,
  validating,
}: {
  provider: GoogleClientIdProvider;
  value: string;
  source: 'environment' | 'admin' | null;
  secretSource?: 'admin' | 'env' | 'missing';
  secretDraft?: string;
  credentialCheckMessage?: string;
  verifyingCredentials?: boolean;
  loading: boolean;
  saving: boolean;
  error: string;
  notice: string;
  onChange: (value: string) => void;
  onSecretChange?: (value: string) => void;
  onSave: () => void;
  onValidate: () => void;
  onReset: () => void;
  onRemoveSecret?: () => void;
  onVerifyCredentials?: () => void;
  onRetry: () => void;
  validation?: IntegrationDraftValidationResult;
  validating: boolean;
}) {
  const label = googleClientIdLabels[provider];
  const inputId = `google-${provider}-client-id`;
  return (
    <div className="mt-5 border-t border-[#E2E3DF] pt-4">
      {loading ? <p role="status" className="text-sm text-[#64748B]">Loading {label} Client ID…</p> : <>
        <div className={provider === 'signin' ? '' : 'grid gap-3 md:grid-cols-2'}>
          <label className="block text-sm font-semibold text-[#334155]" htmlFor={inputId}>
            {label} client ID
            <input
              id={inputId}
              className="mt-2 block w-full min-w-0 rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-normal text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
              type="password"
              value={value}
              onChange={event => onChange(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              disabled={saving}
            />
          </label>
          {provider !== 'signin' && <label className="block text-sm font-semibold text-[#334155]" htmlFor={`google-${provider}-client-secret`}>
            <span className="flex items-center justify-between gap-2">
              <span>{label} client secret</span>
              <span className="rounded-full border border-[#CBD5E1] bg-slate-50 px-2 py-1 text-[10px] font-bold text-[#475569]">
                {secretSource === 'admin'
                  ? 'Saved in Admin Settings'
                  : secretSource === 'env' ? 'From .env' : 'Not configured'}
              </span>
            </span>
            <input
              id={`google-${provider}-client-secret`}
              className="mt-2 block w-full min-w-0 rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-normal text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
              type="password"
              value={secretDraft || ''}
              onChange={event => onSecretChange?.(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              disabled={saving}
            />
          </label>}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:opacity-50"
            onClick={onValidate}
            disabled={saving || validating}
          >
            {validating ? 'Validating…' : `Validate ${label} client ID`}
          </button>
          <button
            type="button"
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F] focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:opacity-50"
            onClick={onSave}
            disabled={saving}
          >
            {provider === 'signin' ? `Save ${label} client ID` : `Save ${label} credentials`}
          </button>
          {provider !== 'signin' && <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:opacity-50"
            onClick={onVerifyCredentials}
            disabled={saving || verifyingCredentials}
          >
            {verifyingCredentials ? 'Checking with Google…' : 'Check client ID and secret with Google'}
          </button>}
        </div>
        <p className="mt-2 text-xs leading-5 text-[#64748B]">
          {source === 'admin' ? 'Using a saved Admin override.' : 'Default comes from this provider’s backend environment variable.'}
          {' '}The field is masked; reset affects only this integration.
          {provider !== 'signin' && ' The client secret is write-only and stored encrypted. Configure EVENT_QR_ENCRYPTION_KEY on the backend before saving. A changed ID must be paired with its matching secret and may require reconnection.'}
        </p>
        {validation && <p
          role="status"
          className={`mt-3 rounded-lg border p-3 text-xs leading-5 ${settingsNoticeClass(validation.status, validation.message)}`}
        >
          Validation: {validation.status.replaceAll('_', ' ')} — {validation.message}
        </p>}
        <button
          type="button"
          className="mt-3 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:opacity-50"
          onClick={onReset}
          disabled={saving}
        >
          Reset {label} Client ID to .env default
        </button>
        {provider !== 'signin' && secretSource === 'admin' && <button
          type="button"
          className="ml-2 mt-3 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:opacity-50"
          onClick={onRemoveSecret}
          disabled={saving}
        >
          Remove saved secret
        </button>}
      </>}
      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error} <button className="ml-2 font-bold underline" onClick={onRetry}>Retry</button></p>}
      {notice && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {credentialCheckMessage && <p role="status" className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-800">{credentialCheckMessage}</p>}
    </div>
  );
}

function integrationBadge(status: IntegrationStatus['status']) {
  if (status === 'VALID') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'PENDING') return 'border-amber-200 bg-amber-50 text-amber-800';
  if (status === 'NOT_CONFIGURED') return 'border-slate-200 bg-slate-50 text-slate-700';
  if (status === 'CONNECTION_ERROR' || status === 'PERMISSION_DENIED') return 'border-orange-200 bg-orange-50 text-orange-800';
  return 'border-rose-200 bg-rose-50 text-rose-800';
}

function settingsNoticeClass(status?: IntegrationStatus['status'], notice = '') {
  return notice.toLowerCase().includes('could not be refreshed')
    || notice.toLowerCase().includes('no provider check')
    || (status && status !== 'VALID')
    ? 'border-amber-200 bg-amber-50 text-amber-900'
    : 'border-emerald-200 bg-emerald-50 text-emerald-800';
}

export default function SettingsSection() {
  const [apiHealthOpen, setApiHealthOpen] = useState(false);
  const [apiHealthClosing, setApiHealthClosing] = useState(false);
  const [settingsUnlocked, setSettingsUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinResetNotice, setPinResetNotice] = useState('');
  const [accessSaving, setAccessSaving] = useState(false);
  const [emailCodePurpose, setEmailCodePurpose] = useState<'settings_change' | 'pin_reset' | null>(null);
  const [emailCodeInput, setEmailCodeInput] = useState('');
  const [emailCodeError, setEmailCodeError] = useState('');
  const [emailCodeSaving, setEmailCodeSaving] = useState(false);
  const emailCodeResolver = useRef<((approved: boolean) => void) | null>(null);
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [oauthReady, setOauthReady] = useState(false);
  const [googleClientIds, setGoogleClientIds] = useState<Record<GoogleClientIdProvider, string>>({
    signin: '',
    drive: '',
    calendar: '',
  });
  const [googleClientIdOriginals, setGoogleClientIdOriginals] = useState<Record<GoogleClientIdProvider, string>>({
    signin: '',
    drive: '',
    calendar: '',
  });
  const [googleClientIdSources, setGoogleClientIdSources] = useState<Record<GoogleClientIdProvider, 'environment' | 'admin' | null>>({
    signin: null,
    drive: null,
    calendar: null,
  });
  const [googleClientSecretSources, setGoogleClientSecretSources] = useState<Record<GoogleClientIdProvider, 'admin' | 'env' | 'missing'>>({
    signin: 'missing',
    drive: 'missing',
    calendar: 'missing',
  });
  const [googleClientSecretDrafts, setGoogleClientSecretDrafts] = useState<Record<GoogleClientIdProvider, string>>({
    signin: '',
    drive: '',
    calendar: '',
  });
  const [googleClientIdLoading, setGoogleClientIdLoading] = useState<Record<GoogleClientIdProvider, boolean>>({
    signin: true,
    drive: true,
    calendar: true,
  });
  const [googleClientIdSaving, setGoogleClientIdSaving] = useState<GoogleClientIdProvider | null>(null);
  const [googleClientIdErrors, setGoogleClientIdErrors] = useState<Record<GoogleClientIdProvider, string>>({
    signin: '',
    drive: '',
    calendar: '',
  });
  const [googleClientIdNotices, setGoogleClientIdNotices] = useState<Record<GoogleClientIdProvider, string>>({
    signin: '',
    drive: '',
    calendar: '',
  });
  const [googleCredentialCheckMessages, setGoogleCredentialCheckMessages] = useState<Record<'drive' | 'calendar', string>>({
    drive: '',
    calendar: '',
  });
  const [googleCredentialCheckInProgress, setGoogleCredentialCheckInProgress] = useState<'drive' | 'calendar' | null>(null);
  const [recaptchaEnabled, setRecaptchaEnabled] = useState(false);
  const [recaptchaSiteKey, setRecaptchaSiteKey] = useState('');
  const [recaptchaLoadedSiteKey, setRecaptchaLoadedSiteKey] = useState('');
  const [recaptchaSecretDraft, setRecaptchaSecretDraft] = useState('');
  const [recaptchaSecretConfigured, setRecaptchaSecretConfigured] = useState(false);
  const [recaptchaSecretSource, setRecaptchaSecretSource] = useState<'admin' | 'env' | 'missing'>('missing');
  const recaptchaConfigured = Boolean(recaptchaSiteKey.trim()) && recaptchaSecretConfigured;
  const [mapPickerEnabled, setMapPickerEnabled] = useState(false);
  const [tileProviderApiKey, setTileProviderApiKey] = useState('');
  const [tileProviderKeyConfigured, setTileProviderKeyConfigured] = useState(false);
  const [calendarConfigured, setCalendarConfigured] = useState(false);
  const [calendarIdConfigured, setCalendarIdConfigured] = useState(false);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [calendarReconnectRequired, setCalendarReconnectRequired] = useState(false);
  const [calendarEnabled, setCalendarEnabled] = useState(true);
  const [calendarSettingAvailable, setCalendarSettingAvailable] = useState(false);
  const [calendarMissing, setCalendarMissing] = useState<string[]>([]);
  const [driveConfigured, setDriveConfigured] = useState(false);
  const [driveConnected, setDriveConnected] = useState(false);
  const [driveReconnectRequired, setDriveReconnectRequired] = useState(false);
  const [driveEnabled, setDriveEnabled] = useState(false);
  const [driveSettingAvailable, setDriveSettingAvailable] = useState(false);
  const [driveMissing, setDriveMissing] = useState<string[]>([]);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushConfigured, setPushConfigured] = useState(false);
  const [pushSettingAvailable, setPushSettingAvailable] = useState(false);
  const [firebaseWebConfigInput, setFirebaseWebConfigInput] = useState(() => serializeFirebaseWebConfig(defaultFirebaseWebConfig));
  const [firebaseWebConfigConfigured, setFirebaseWebConfigConfigured] = useState(false);
  const [integrationStatuses, setIntegrationStatuses] = useState<Partial<Record<IntegrationProvider, IntegrationStatus>>>({});
  const [integrationLoading, setIntegrationLoading] = useState(false);
  const [integrationValidating, setIntegrationValidating] = useState<IntegrationProvider | null>(null);
  const [integrationValidatingAll, setIntegrationValidatingAll] = useState(false);
  const [integrationError, setIntegrationError] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const [integrationNoticeTone, setIntegrationNoticeTone] = useState<'success' | 'warning'>('success');
  const [draftValidationResults, setDraftValidationResults] = useState<Record<string, IntegrationDraftValidationResult>>({});
  const [draftValidationInProgress, setDraftValidationInProgress] = useState<string | null>(null);
  const draftValidationCache = useRef(new Map<string, { result: IntegrationDraftValidationResult; checkedAt: number }>());
  const apiHealthTriggerRef = useRef<HTMLButtonElement>(null);
  const apiHealthDialogRef = useRef<HTMLDivElement>(null);
  const apiHealthCloseRef = useRef<HTMLButtonElement>(null);
  const apiHealthWasOpenRef = useRef(false);
  const apiHealthCloseTimerRef = useRef<number | null>(null);

  const [oauthLoading, setOauthLoading] = useState(true);
  const [recaptchaLoading, setRecaptchaLoading] = useState(true);
  const [mapPickerLoading, setMapPickerLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [driveLoading, setDriveLoading] = useState(true);
  const [pushLoading, setPushLoading] = useState(true);

  const [oauthSaving, setOauthSaving] = useState(false);
  const [recaptchaSaving, setRecaptchaSaving] = useState(false);
  const [mapPickerSaving, setMapPickerSaving] = useState(false);
  const [calendarSaving, setCalendarSaving] = useState(false);
  const [driveSaving, setDriveSaving] = useState(false);
  const [pushSaving, setPushSaving] = useState(false);
  const [firebaseWebConfigSaving, setFirebaseWebConfigSaving] = useState(false);

  const [oauthError, setOauthError] = useState('');
  const [recaptchaError, setRecaptchaError] = useState('');
  const [mapPickerError, setMapPickerError] = useState('');
  const [oauthNotice, setOauthNotice] = useState('');
  const [recaptchaNotice, setRecaptchaNotice] = useState('');
  const [mapPickerNotice, setMapPickerNotice] = useState('');
  const [calendarError, setCalendarError] = useState('');
  const [calendarNotice, setCalendarNotice] = useState('');
  const [driveError, setDriveError] = useState('');
  const [driveNotice, setDriveNotice] = useState('');
  const [pushError, setPushError] = useState('');
  const [pushNotice, setPushNotice] = useState('');
  const [firebaseWebConfigErrorMessage, setFirebaseWebConfigErrorMessage] = useState('');
  const [firebaseWebConfigNotice, setFirebaseWebConfigNotice] = useState('');

  const requestSettingsChangeApproval = async () => {
    await eventApi.sendAdminSettingsEmailCode('settings_change');
    setEmailCodeInput('');
    setEmailCodeError('');
    setEmailCodePurpose('settings_change');
    return new Promise<boolean>(resolve => { emailCodeResolver.current = resolve; });
  };

  const runDraftValidation = async (
    provider: IntegrationDraftProvider,
    draft: IntegrationDraftConfiguration,
  ) => {
    const key = draftValidationKey(provider, draft);
    setDraftValidationInProgress(key);
    try {
      const result = await eventApi.validateIntegrationDraft(provider, draft);
      setDraftValidationResults(previous => ({ ...previous, [key]: result }));
      draftValidationCache.current.set(key, { result, checkedAt: Date.now() });
      return result;
    } finally {
      setDraftValidationInProgress(null);
    }
  };

  const validateBeforeApply = async (
    provider: IntegrationDraftProvider,
    draft: IntegrationDraftConfiguration,
  ) => {
    const key = draftValidationKey(provider, draft);
    const cached = draftValidationCache.current.get(key);
    const result = cached && Date.now() - cached.checkedAt < 60_000
      ? cached.result
      : await runDraftValidation(provider, draft);
    if (result.status === 'INVALID') {
      throw new Error(`Validation failed: ${result.message} ${result.troubleshooting}`);
    }
    return result;
  };

  const draftValidationFor = (
    provider: IntegrationDraftProvider,
    draft: IntegrationDraftConfiguration,
  ) => draftValidationResults[draftValidationKey(provider, draft)];

  const loadIntegrationStatuses = useCallback(async () => {
    setIntegrationLoading(true);
    setIntegrationError('');
    try {
      const statuses = await eventApi.integrationStatuses();
      setIntegrationStatuses(Object.fromEntries(statuses.map(status => [status.provider, status])));
    } catch (caught) {
      setIntegrationError(caught instanceof Error ? caught.message : 'Integration statuses could not be loaded.');
    } finally {
      setIntegrationLoading(false);
    }
  }, []);

  const validateSavedIntegrations = async (providers: IntegrationProvider[]) => {
    setIntegrationError('');
    const checkedAt = new Date();
    const settled = await Promise.allSettled(providers.map(provider => eventApi.validateIntegration(provider)));
    const statuses = settled.map((result, index): IntegrationStatus => result.status === 'fulfilled'
      ? result.value
      : {
        provider: providers[index],
        status: 'CONNECTION_ERROR',
        configured: false,
        message: 'The provider health check could not be completed after saving the setting.',
        lastChecked: checkedAt.toISOString(),
        nextCheck: new Date(checkedAt.getTime() + 60_000).toISOString(),
        troubleshooting: 'Retry this integration from API Health.',
      });
    const failed = settled.some(result => result.status === 'rejected');
    if (failed) setIntegrationError('One or more provider health checks could not be completed. Retry from API Health.');
    setIntegrationStatuses(current => ({
      ...current,
      ...Object.fromEntries(statuses.map(status => [status.provider, status])),
    }));
    const names = new Map(integrationCards.map(card => [card.provider, card.name]));
    const summary = statuses
      .map(status => `${names.get(status.provider) || status.provider}: ${status.status} — ${status.message}`)
      .join(' ');
    setIntegrationNotice(summary);
    setIntegrationNoticeTone(statuses.every(status => status.status === 'VALID') ? 'success' : 'warning');
    return statuses;
  };

  const savedIntegrationSummary = (statuses: IntegrationStatus[]) => {
    const names = new Map(integrationCards.map(card => [card.provider, card.name]));
    return statuses.map(status => `${names.get(status.provider) || status.provider}: ${status.status} — ${status.message}`).join(' ');
  };

  const runIntegrationValidation = async (provider: IntegrationProvider) => {
    setIntegrationValidating(provider);
    setIntegrationError('');
    setIntegrationNotice('');
    try {
      const status = await eventApi.validateIntegration(provider);
      setIntegrationStatuses(current => ({ ...current, [provider]: status }));
      setIntegrationNotice(`${integrationCards.find(card => card.provider === provider)?.name || provider}: ${status.message}`);
      setIntegrationNoticeTone(status.status === 'VALID' ? 'success' : 'warning');
    } catch (caught) {
      setIntegrationError(caught instanceof Error ? caught.message : 'Integration validation could not be completed.');
    } finally {
      setIntegrationValidating(null);
    }
  };

  const runAllIntegrationValidations = async () => {
    setIntegrationValidatingAll(true);
    setIntegrationError('');
    setIntegrationNotice('');
    try {
      const statuses = await eventApi.validateAllIntegrations();
      setIntegrationStatuses(Object.fromEntries(statuses.map(status => [status.provider, status])));
      const validCount = statuses.filter(status => status.status === 'VALID').length;
      const needsAttention = statuses.length - validCount;
      setIntegrationNotice(`Validated ${statuses.length} integrations; ${validCount} passed${needsAttention ? ` and ${needsAttention} need attention` : ''}.`);
      setIntegrationNoticeTone(needsAttention ? 'warning' : 'success');
    } catch (caught) {
      setIntegrationError(caught instanceof Error ? caught.message : 'Integration validation could not be completed.');
    } finally {
      setIntegrationValidatingAll(false);
    }
  };

  const closeApiHealth = useCallback(() => {
    if (apiHealthClosing) return;
    setApiHealthClosing(true);
    apiHealthCloseTimerRef.current = window.setTimeout(() => {
      setApiHealthOpen(false);
      setApiHealthClosing(false);
      apiHealthCloseTimerRef.current = null;
    }, 180);
  }, [apiHealthClosing]);

  const apiHealthIndicator = (() => {
    const statuses = integrationCards.map(({ provider }) => integrationStatuses[provider]?.status);
    if (statuses.some(status => status && ['INVALID', 'EXPIRED', 'CONNECTION_ERROR', 'PERMISSION_DENIED', 'UNKNOWN_ERROR'].includes(status))) {
      return { label: 'Issues detected', color: 'bg-rose-500' };
    }
    if (statuses.every(status => status === 'VALID')) return { label: 'All healthy', color: 'bg-emerald-500' };
    if (statuses.some(status => status === 'PENDING')) return { label: 'Needs review', color: 'bg-amber-400' };
    return { label: 'Not checked', color: 'bg-slate-400' };
  })();

  useEffect(() => {
    if (!apiHealthOpen) {
      if (apiHealthWasOpenRef.current) {
        apiHealthWasOpenRef.current = false;
        apiHealthTriggerRef.current?.focus();
      }
      return undefined;
    }
    apiHealthWasOpenRef.current = true;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => apiHealthCloseRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeApiHealth();
      } else if (event.key === 'Tab') {
        const dialog = apiHealthDialogRef.current;
        if (!dialog) return;
        const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ));
        if (focusable.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [apiHealthOpen, closeApiHealth]);

  useEffect(() => () => {
    if (apiHealthCloseTimerRef.current !== null) window.clearTimeout(apiHealthCloseTimerRef.current);
  }, []);

  const verifyPin = async (event: React.FormEvent) => {
    event.preventDefault();
    setAccessSaving(true);
    setPinError('');
    try {
      await eventApi.verifyAdminSettingsPin(pinInput);
      setSettingsUnlocked(true);
      setPinInput('');
    } catch (caught) {
      setPinError(caught instanceof Error ? caught.message : 'The admin settings PIN could not be verified.');
    } finally {
      setAccessSaving(false);
    }
  };

  const requestPinReset = async () => {
    setAccessSaving(true);
    setPinError('');
    setPinResetNotice('');
    try {
      await eventApi.sendAdminSettingsEmailCode('pin_reset');
      setEmailCodeInput('');
      setEmailCodeError('');
      setEmailCodePurpose('pin_reset');
    } catch (caught) {
      setPinError(caught instanceof Error ? caught.message : 'A PIN reset code could not be sent.');
    } finally {
      setAccessSaving(false);
    }
  };

  const cancelEmailCode = () => {
    setEmailCodePurpose(null);
    setEmailCodeInput('');
    emailCodeResolver.current?.(false);
    emailCodeResolver.current = null;
  };

  const submitEmailCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!emailCodePurpose) return;
    setEmailCodeSaving(true);
    setEmailCodeError('');
    try {
      const result = await eventApi.verifyAdminSettingsEmailCode(emailCodePurpose, emailCodeInput.trim());
      const purpose = emailCodePurpose;
      setEmailCodePurpose(null);
      setEmailCodeInput('');
      if (purpose === 'pin_reset') {
        setSettingsUnlocked(false);
        setPinResetNotice(result.detail || 'Email verified. Update SU_PIN in the backend .env file and restart the backend.');
      } else {
        emailCodeResolver.current?.(true);
      }
      emailCodeResolver.current = null;
    } catch (caught) {
      setEmailCodeError(caught instanceof Error ? caught.message : 'The email verification code could not be verified.');
    } finally {
      setEmailCodeSaving(false);
    }
  };

  const connectGoogleCalendar = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      if (await requestSettingsChangeApproval()) {
        window.location.assign(eventApi.googleCalendarAuthorizeUrl());
      }
    } catch (caught) {
      setCalendarError(caught instanceof Error ? caught.message : 'Google Calendar connection could not be started.');
    }
  };

  const connectGoogleDrive = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      if (await requestSettingsChangeApproval()) {
        window.location.assign(eventApi.googleDriveAuthorizeUrl());
      }
    } catch (caught) {
      setDriveError(caught instanceof Error ? caught.message : 'Google Drive connection could not be started.');
    }
  };

  const firebaseWebConfigReady = (() => {
    try {
      parseFirebaseWebConfig(firebaseWebConfigInput);
      return true;
    } catch {
      return false;
    }
  })();
  const firebaseWebConfigDraft = (() => {
    try {
      return parseFirebaseWebConfig(firebaseWebConfigInput);
    } catch {
      return null;
    }
  })();
  const firebaseDraftValidationKey = firebaseWebConfigDraft
    ? draftValidationKey('firebase_messaging', { firebaseWebConfig: firebaseWebConfigDraft })
    : '';
  const firebaseDraftValidation = firebaseWebConfigDraft
    ? draftValidationFor('firebase_messaging', { firebaseWebConfig: firebaseWebConfigDraft })
    : undefined;

  const loadPushNotifications = useCallback(async () => {
    setPushLoading(true);
    setPushError('');
    try {
      const status = await eventApi.pushNotificationSettings();
      if (!status.available) throw new Error('The persistent setting is unavailable. Push notifications remain disabled.');
      setPushEnabled(status.enabled);
      setPushConfigured(status.configured);
      setPushSettingAvailable(status.available);
      setFirebaseWebConfigInput(serializeFirebaseWebConfig({ ...defaultFirebaseWebConfig, ...status.firebaseWebConfig }));
      setFirebaseWebConfigConfigured(status.firebaseWebConfigConfigured);
    } catch (caught) {
      setPushError(caught instanceof Error ? caught.message : 'Push notification settings could not be loaded.');
    } finally {
      setPushLoading(false);
    }
  }, []);

  const loadGoogleDrive = useCallback(async () => {
    setDriveLoading(true);
    setDriveError('');
    try {
      const status = await eventApi.googleDriveSettings();
      setDriveConfigured(status.configured);
      setDriveConnected(status.connected);
      setDriveReconnectRequired(status.reconnectRequired);
      setDriveEnabled(status.enabled);
      setDriveSettingAvailable(status.settingAvailable);
      setDriveMissing(status.missing);
      return status;
    } catch (caught) {
      setDriveError(caught instanceof Error ? caught.message : 'Google Drive settings could not be loaded.');
      return null;
    } finally {
      setDriveLoading(false);
    }
  }, []);

  const loadCalendar = useCallback(async () => {
    setCalendarLoading(true);
    setCalendarError('');
    try {
      const status = await eventApi.googleCalendarStatus();
      setCalendarConfigured(status.configured === true);
      setCalendarIdConfigured(status.calendarIdConfigured);
      setCalendarConnected(status.connected === true);
      setCalendarReconnectRequired(status.reconnectRequired === true);
      setCalendarEnabled(status.enabled);
      setCalendarSettingAvailable(status.settingAvailable);
      setCalendarMissing(status.missing ?? []);
      return status;
    } catch (caught) {
      setCalendarError(caught instanceof Error ? caught.message : 'Google Calendar status could not be loaded.');
      return null;
    } finally {
      setCalendarLoading(false);
    }
  }, []);

  const loadOauth = useCallback(async () => {
    setOauthLoading(true);
    setOauthError('');
    try {
      const [setting, config] = await Promise.all([eventApi.googleOAuthSettings(), eventApi.googleConfig()]);
      if (!setting.available) throw new Error('The persistent setting is unavailable. Google sign-in remains disabled.');
      setOauthEnabled(setting.enabled);
      setOauthConfigured(setting.configured);
      setOauthReady(config.configurationAvailable);
      return config.configurationAvailable;
    } catch (caught) {
      setOauthError(caught instanceof Error ? caught.message : 'Settings could not be loaded.');
    } finally {
      setOauthLoading(false);
    }
  }, []);

  const loadGoogleClientId = useCallback(async (provider: GoogleClientIdProvider) => {
    setGoogleClientIdLoading(previous => ({ ...previous, [provider]: true }));
    setGoogleClientIdErrors(previous => ({ ...previous, [provider]: '' }));
    try {
      const status = await eventApi.googleClientIdSettings(provider);
      if (!status.available) throw new Error('The saved Client ID setting is unavailable.');
      setGoogleClientIds(previous => ({ ...previous, [provider]: status.clientId }));
      setGoogleClientIdOriginals(previous => ({ ...previous, [provider]: status.clientId }));
      setGoogleClientIdSources(previous => ({ ...previous, [provider]: status.source }));
      if (provider !== 'signin') {
        setGoogleClientSecretSources(previous => ({
          ...previous,
          [provider]: status.secretSource ?? (status.secretConfigured ? 'env' : 'missing'),
        }));
        setGoogleClientIdNotices(previous => ({
          ...previous,
          [provider]: status.secretStorageError
            ? 'The saved secret could not be decrypted. The effective source is shown above; confirm EVENT_QR_ENCRYPTION_KEY and re-save the secret if needed.'
            : '',
        }));
      }
    } catch (caught) {
      setGoogleClientIdErrors(previous => ({
        ...previous,
        [provider]: googleClientIdRequestError(caught, `${googleClientIdLabels[provider]} Client ID could not be loaded.`),
      }));
    } finally {
      setGoogleClientIdLoading(previous => ({ ...previous, [provider]: false }));
    }
  }, []);

  const loadGoogleClientIds = useCallback(async () => {
    await Promise.all(googleClientIdProviders.map(provider => loadGoogleClientId(provider)));
  }, [loadGoogleClientId]);

  const checkGoogleCredentials = useCallback(async (
    provider: 'drive' | 'calendar',
    reconnectRequiredOverride?: boolean,
  ) => {
    setGoogleCredentialCheckInProgress(provider);
    setGoogleClientIdErrors(previous => ({ ...previous, [provider]: '' }));
    setGoogleCredentialCheckMessages(previous => ({ ...previous, [provider]: '' }));
    try {
      const result = await eventApi.verifyGoogleCredentials(provider);
      const reconnectRequired = reconnectRequiredOverride
        ?? (provider === 'drive' ? driveReconnectRequired : calendarReconnectRequired);
      setGoogleCredentialCheckMessages(previous => ({
        ...previous,
        [provider]: googleCredentialVerificationNotice(result, reconnectRequired),
      }));
      return result;
    } catch (caught) {
      setGoogleClientIdErrors(previous => ({
        ...previous,
        [provider]: googleClientIdRequestError(caught, `Google ${provider} credentials could not be verified.`),
      }));
      return null;
    } finally {
      setGoogleCredentialCheckInProgress(null);
    }
  }, [driveReconnectRequired, calendarReconnectRequired]);

  const loadRecaptcha = useCallback(async () => {
    setRecaptchaLoading(true);
    setRecaptchaError('');
    try {
      const status = await eventApi.recaptchaSettings();
      if (!status.available) throw new Error('The persistent setting is unavailable. reCAPTCHA remains disabled.');
      setRecaptchaEnabled(status.enabled);
      const activeSiteKey = status.siteKey?.trim()
        || import.meta.env.VITE_RECAPTCHA_SITE_KEY
        || '';
      setRecaptchaSiteKey(activeSiteKey);
      setRecaptchaLoadedSiteKey(activeSiteKey);
      setRecaptchaSecretConfigured(status.secretConfigured ?? status.configured);
      setRecaptchaSecretSource(status.secretSource ?? ((status.secretConfigured ?? status.configured) ? 'env' : 'missing'));
    } catch (caught) {
      setRecaptchaError(caught instanceof Error ? caught.message : 'Settings could not be loaded.');
    } finally {
      setRecaptchaLoading(false);
    }
  }, []);

  const loadMapPicker = useCallback(async () => {
    setMapPickerLoading(true);
    setMapPickerError('');
    try {
      const status = await eventApi.mapPickerSettings();
      if (!status.available) throw new Error('The persistent setting is unavailable. Map picker remains disabled.');
      setMapPickerEnabled(status.enabled);
      setTileProviderKeyConfigured(status.tileProviderKeyConfigured);
    } catch (caught) {
      setMapPickerError(caught instanceof Error ? caught.message : 'Settings could not be loaded.');
    } finally {
      setMapPickerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!settingsUnlocked) return;
    void loadOauth();
    void loadGoogleClientIds();
    void loadRecaptcha();
    void loadMapPicker();
    void loadCalendar();
    if (!new URLSearchParams(window.location.search).has('googleDrive')) void loadGoogleDrive();
    void loadPushNotifications();
    void loadIntegrationStatuses();
  }, [settingsUnlocked, loadOauth, loadGoogleClientIds, loadRecaptcha, loadMapPicker, loadCalendar, loadGoogleDrive, loadPushNotifications, loadIntegrationStatuses]);

  useEffect(() => {
    if (!settingsUnlocked) return undefined;
    const refresh = () => {
      if (document.visibilityState === 'visible') void loadIntegrationStatuses();
    };
    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [settingsUnlocked, loadIntegrationStatuses]);

  useEffect(() => {
    if (!settingsUnlocked) return;
    const params = new URLSearchParams(window.location.search);
    const result = params.get('googleCalendar');
    if (!result) return;
    const reason = params.get('googleCalendarReason') || 'unknown';
    const safeReason = Object.hasOwn(calendarAuthorizationFailureMessages, reason) ? reason : 'unknown';
    setCalendarNotice(result === 'connected'
      ? 'Google Calendar connected successfully. New and edited events will sync to the configured institutional calendar.'
      : calendarAuthorizationFailureMessages[safeReason]);
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('googleCalendar');
    cleanUrl.searchParams.delete('googleCalendarReason');
    window.history.replaceState({}, '', cleanUrl);
    void loadCalendar();
  }, [settingsUnlocked, loadCalendar]);

  useEffect(() => {
    if (!settingsUnlocked) return;
    const params = new URLSearchParams(window.location.search);
    const result = params.get('googleDrive');
    if (!result) {
      if (params.has('googleDriveReason')) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('googleDriveReason');
        window.history.replaceState({}, '', cleanUrl);
      }
      return;
    }
    const requestedReason = params.get('googleDriveReason') || '';
    const reason = Object.hasOwn(driveAuthorizationFailureMessages, requestedReason)
      ? requestedReason
      : 'unknown';
    void loadGoogleDrive();
    if (result === 'connected') {
      setDriveError('');
      setDriveNotice('Google Drive connected. Attendance PDFs can now be saved privately to this Admin’s Drive.');
    } else {
      setDriveNotice('');
      setDriveError(driveAuthorizationFailureMessages[reason]);
    }
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('googleDrive');
    cleanUrl.searchParams.delete('googleDriveReason');
    window.history.replaceState({}, '', cleanUrl);
  }, [settingsUnlocked, loadGoogleDrive]);

  const saveOauth = async (value: boolean) => {
    setOauthSaving(true);
    setOauthError('');
    setOauthNotice('');
    try {
      const preflight = value
        ? await validateBeforeApply('google_oauth', { clientId: googleClientIds.signin })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.updateGoogleOAuthSettings(value);
      if (!result.available) throw new Error('The setting could not be confirmed. Google sign-in remains disabled.');
      setOauthEnabled(result.enabled);
      const configured = await loadOauth();
      const statuses = await validateSavedIntegrations(['google_oauth']);
      const notice = value && !configured
        ? 'Saved. Google sign-in remains unavailable until its backend Client ID and access policy are configured.'
        : `Google sign-in has been ${value ? 'enabled' : 'disabled'} for sign-in and signup.`;
      setOauthNotice(`${notice} ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${savedIntegrationSummary(statuses)}`);
    } catch (caught) {
      setOauthError(caught instanceof Error ? caught.message : 'The setting could not be saved.');
    } finally {
      setOauthSaving(false);
    }
  };

  const saveGoogleClientId = async (provider: GoogleClientIdProvider, reset = false, removeSecret = false) => {
    setGoogleClientIdSaving(provider);
    setGoogleClientIdErrors(previous => ({ ...previous, [provider]: '' }));
    setGoogleClientIdNotices(previous => ({ ...previous, [provider]: '' }));
    try {
      const validationProvider: IntegrationDraftProvider = provider === 'signin'
        ? 'google_oauth'
        : provider === 'calendar'
          ? 'google_calendar'
          : 'google_drive';
      const clientIdChanged = provider === 'signin'
          || reset
          || googleClientIds[provider].trim() !== googleClientIdOriginals[provider].trim();
      const secretKey = provider === 'signin' || reset || removeSecret
          ? undefined
          : googleClientSecretDrafts[provider].trim() || undefined;
      if (!reset && !removeSecret && provider !== 'signin' && !clientIdChanged && secretKey === undefined) {
          throw new Error('Change the Client ID or enter a new secret before saving.');
      }
      const preflight = provider !== 'signin' && (secretKey !== undefined || removeSecret)
          ? null
          : await validateBeforeApply(
        validationProvider,
        reset ? { useEnvironmentDefault: true } : { clientId: googleClientIds[provider] },
      );
      if (!await requestSettingsChangeApproval()) return;
      const result = reset
        ? await eventApi.resetGoogleClientId(provider)
          : removeSecret
          ? await eventApi.updateGoogleClientId(provider, undefined, '')
            : provider === 'signin'
              ? await eventApi.updateGoogleClientId(provider, googleClientIds[provider])
              : secretKey === undefined
                ? await eventApi.updateGoogleClientId(
                  provider,
                  clientIdChanged ? googleClientIds[provider] : undefined,
                )
                : await eventApi.updateGoogleClientId(
                  provider,
                  clientIdChanged ? googleClientIds[provider] : undefined,
                  secretKey,
                );
      if (!result.available) throw new Error('The Client ID setting could not be confirmed.');
      setGoogleClientIds(previous => ({ ...previous, [provider]: result.clientId }));
      setGoogleClientIdOriginals(previous => ({ ...previous, [provider]: result.clientId }));
      setGoogleClientIdSources(previous => ({ ...previous, [provider]: result.source }));
      if (provider !== 'signin') {
        if (!reset) setGoogleClientSecretDrafts(previous => ({ ...previous, [provider]: '' }));
        setGoogleClientSecretSources(previous => ({
          ...previous,
          [provider]: result.secretSource ?? (result.secretConfigured ? 'env' : 'missing'),
        }));
      }
      if (provider === 'signin') await loadOauth();
      const label = googleClientIdLabels[provider];
      const validationNotice = preflight ? preApplyValidationNotice(preflight) : '';
      const changedOneCredential = !reset
          && !removeSecret
          && provider !== 'signin'
          && (clientIdChanged !== Boolean(secretKey));
      const oneCredentialWarning = changedOneCredential
          ? clientIdChanged
            ? 'Only the Client ID was changed. Save its matching secret before reconnecting; a mismatched pair will be rejected.'
            : 'Only the secret was changed. Confirm it belongs to the active Client ID before reconnecting.'
          : '';
      setGoogleClientIdNotices(previous => ({
        ...previous,
        [provider]: reset
            ? `${label} Client ID reset to its backend environment default. Existing authorization data was retained. ${validationNotice}`
            : removeSecret
              ? `${label} saved secret removed; the backend environment fallback is now active if configured.`
          : provider === 'signin'
            ? `${label} Client ID saved. A real Google sign-in is required to verify authorization. ${validationNotice}`
              : `${label} credentials saved. ${oneCredentialWarning} ${validationNotice}`.trim(),
      }));
      if (provider === 'drive' || provider === 'calendar') {
          const status = provider === 'drive' ? await loadGoogleDrive() : await loadCalendar();
          await checkGoogleCredentials(provider, Boolean(status?.reconnectRequired));
      }
    } catch (caught) {
      setGoogleClientIdErrors(previous => ({
        ...previous,
        [provider]: googleClientIdRequestError(caught, `${googleClientIdLabels[provider]} Client ID could not be saved.`),
      }));
    } finally {
      setGoogleClientIdSaving(null);
    }
  };

  const changeGoogleClientSecret = (provider: 'drive' | 'calendar', value: string) => {
    setGoogleClientSecretDrafts(previous => ({ ...previous, [provider]: value }));
    setGoogleClientIdErrors(previous => ({ ...previous, [provider]: '' }));
    setGoogleClientIdNotices(previous => ({ ...previous, [provider]: '' }));
    setGoogleCredentialCheckMessages(previous => ({ ...previous, [provider]: '' }));
  };

  const validateGoogleClientId = async (provider: GoogleClientIdProvider) => {
    const validationProvider: IntegrationDraftProvider = provider === 'signin'
      ? 'google_oauth'
      : provider === 'calendar'
        ? 'google_calendar'
        : 'google_drive';
    setGoogleClientIdErrors(previous => ({ ...previous, [provider]: '' }));
    try {
      await runDraftValidation(validationProvider, { clientId: googleClientIds[provider] });
    } catch (caught) {
      setGoogleClientIdErrors(previous => ({
        ...previous,
        [provider]: googleClientIdRequestError(caught, `${googleClientIdLabels[provider]} Client ID could not be validated.`),
      }));
    }
  };

  const saveRecaptcha = async (
    enabled: boolean,
    siteKey = recaptchaSiteKey,
    reset = false,
    secretKey?: string,
  ) => {
    setRecaptchaSaving(true);
    setRecaptchaError('');
    setRecaptchaNotice('');
    try {
      const preflight = !reset && (enabled || siteKey.trim())
        ? await validateBeforeApply('recaptcha', { siteKey })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const wasEnabled = recaptchaEnabled;
      const result = secretKey === undefined
        ? await eventApi.updateRecaptchaSettings(enabled, reset ? '' : siteKey)
        : await eventApi.updateRecaptchaSettings(enabled, reset ? '' : siteKey, secretKey);
      if (!result.available) throw new Error('The setting could not be confirmed. reCAPTCHA remains disabled.');
      setRecaptchaSecretDraft('');
      setRecaptchaEnabled(result.enabled);
      const status = await eventApi.recaptchaSettings();
      if (!status.available) throw new Error('The saved reCAPTCHA setting could not be confirmed.');
      const activeSiteKey = status.siteKey?.trim()
        || import.meta.env.VITE_RECAPTCHA_SITE_KEY
        || '';
      setRecaptchaSiteKey(activeSiteKey);
      setRecaptchaLoadedSiteKey(activeSiteKey);
      setRecaptchaSecretConfigured(status.secretConfigured ?? status.configured);
      setRecaptchaSecretSource(status.secretSource ?? ((status.secretConfigured ?? status.configured) ? 'env' : 'missing'));
      const statuses = await validateSavedIntegrations(['recaptcha']);
      const healthSummary = savedIntegrationSummary(statuses);
      if (reset) {
        setRecaptchaNotice(`The Admin site-key override was removed. Login now uses VITE_RECAPTCHA_SITE_KEY as its default; reCAPTCHA ${enabled ? 'remains enabled' : 'remains disabled'}. ${healthSummary}`);
      } else if (secretKey === '') {
        setRecaptchaNotice(`The saved Admin reCAPTCHA secret was removed. Login now uses the backend environment fallback, if configured. ${healthSummary}`);
      } else if (enabled !== wasEnabled) {
        setRecaptchaNotice(enabled
          ? `reCAPTCHA is now required on password login. Users must complete a configured checkbox before signing in. ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${healthSummary}`
          : `reCAPTCHA is no longer required on password login. ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${healthSummary}`);
      } else {
        setRecaptchaNotice(`${secretKey ? 'reCAPTCHA settings saved.' : 'reCAPTCHA site key saved.'} ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${healthSummary}`);
      }
    } catch (caught) {
      setRecaptchaError(caught instanceof Error ? caught.message : 'The setting could not be saved.');
    } finally {
      setRecaptchaSaving(false);
    }
  };

  const saveMapPicker = async (value: boolean, reset = false) => {
    setMapPickerSaving(true);
    setMapPickerError('');
    setMapPickerNotice('');
    try {
      const preflight = value
        ? await validateBeforeApply('map_tiles', { tileProviderApiKey })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const result = reset
        ? await eventApi.updateMapPickerSettings(value, '')
        : await eventApi.updateMapPickerSettings(value);
      if (!result.available) throw new Error('The setting could not be confirmed. Map picker remains disabled.');
      setMapPickerEnabled(result.enabled);
      if (reset) {
        setTileProviderKeyConfigured(result.tileProviderKeyConfigured);
        setTileProviderApiKey('');
      }
      if (reset) {
        setMapPickerNotice('The location map preview was reset to its default hidden state and the unused tile-provider key was cleared.');
      } else if (value) {
        setMapPickerNotice(`The read-only location preview is now enabled in the event form. ${preflight ? preApplyValidationNotice(preflight) : ''}`);
      } else {
        setMapPickerNotice('The location map preview is hidden. Event coordinates still require a confirmed current GPS reading.');
      }
    } catch (caught) {
      setMapPickerError(caught instanceof Error ? caught.message : 'The setting could not be saved.');
      await loadMapPicker();
    } finally {
      setMapPickerSaving(false);
    }
  };

  const saveTileProviderApiKey = async (apiKey = tileProviderApiKey) => {
    setMapPickerSaving(true);
    setMapPickerError('');
    setMapPickerNotice('');
    try {
      const preflight = apiKey.trim()
        ? await validateBeforeApply('map_tiles', { tileProviderApiKey: apiKey })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.updateMapPickerSettings(mapPickerEnabled, apiKey);
      if (!result.available) throw new Error('The key setting could not be confirmed.');
      setTileProviderKeyConfigured(result.tileProviderKeyConfigured);
      setMapPickerNotice(result.tileProviderKeyConfigured
        ? `Tile provider API key saved securely. It is masked in this field. ${preflight ? preApplyValidationNotice(preflight) : ''}`
        : 'Tile provider API key cleared. OpenStreetMap tiles remain unchanged.');
    } catch (caught) {
      setMapPickerError(caught instanceof Error ? caught.message : 'The tile provider API key could not be saved.');
    } finally {
      setMapPickerSaving(false);
    }
  };

  const saveCalendar = async (value: boolean) => {
    setCalendarSaving(true);
    setCalendarError('');
    setCalendarNotice('');
    try {
      const preflight = value
        ? await validateBeforeApply('google_calendar', { clientId: googleClientIds.calendar })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.updateGoogleCalendarSettings(value);
      if (!result.available) throw new Error('The setting could not be confirmed. Google Calendar synchronization remains disabled.');
      setCalendarEnabled(result.enabled);
      const health = await validateSavedIntegrations(['google_calendar']);
      const notice = value
        ? 'Google Calendar is enabled. Existing Admin authorization and event synchronization remain available.'
        : 'Google Calendar is disabled. Existing authorization, tokens, and Calendar events were preserved.';
      setCalendarNotice(`${notice} ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${savedIntegrationSummary(health)}`);
    } catch (caught) {
      setCalendarError(caught instanceof Error ? caught.message : 'The Google Calendar setting could not be saved.');
      await loadCalendar();
    } finally {
      setCalendarSaving(false);
    }
  };

  const saveGoogleDrive = async (value: boolean) => {
    setDriveSaving(true);
    setDriveError('');
    setDriveNotice('');
    try {
      const preflight = value
        ? await validateBeforeApply('google_drive', { clientId: googleClientIds.drive })
        : null;
      if (!await requestSettingsChangeApproval()) return;
      const status = await eventApi.updateGoogleDriveSettings(value);
      setDriveConfigured(status.configured);
      setDriveConnected(status.connected);
      setDriveReconnectRequired(status.reconnectRequired);
      setDriveEnabled(status.enabled);
      setDriveSettingAvailable(status.settingAvailable);
      setDriveMissing(status.missing);
      const health = await validateSavedIntegrations(['google_drive']);
      const notice = value
        ? 'Google Drive uploads are enabled. Reports remain private in the authorizing Admin’s Drive.'
        : 'Google Drive uploads are disabled. Existing Drive authorization and Calendar settings are unchanged.';
      setDriveNotice(`${notice} ${preflight ? `${preApplyValidationNotice(preflight)} ` : ''}${savedIntegrationSummary(health)}`);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Google Drive settings could not be saved.';
      await loadGoogleDrive();
      setDriveError(message);
    } finally {
      setDriveSaving(false);
    }
  };

  const resetGoogleDrive = async () => {
    setDriveSaving(true);
    setDriveError('');
    setDriveNotice('');
    try {
      if (!await requestSettingsChangeApproval()) return;
      const status = await eventApi.resetGoogleDriveSettings();
      setDriveConfigured(status.configured);
      setDriveConnected(status.connected);
      setDriveReconnectRequired(status.reconnectRequired);
      setDriveEnabled(status.enabled);
      setDriveSettingAvailable(status.settingAvailable);
      setDriveMissing(status.missing);
      const health = await validateSavedIntegrations(['google_drive']);
      setDriveNotice(`Google Drive was reset: uploads are disabled and this Admin’s saved Drive authorization was removed. Calendar settings and other Admin accounts were not changed. ${savedIntegrationSummary(health)}`);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Google Drive could not be reset.';
      await loadGoogleDrive();
      setDriveError(message);
    } finally {
      setDriveSaving(false);
    }
  };

  const savePushNotifications = async (value: boolean, reset = false) => {
    setPushSaving(true);
    setPushError('');
    setPushNotice('');
    try {
      let preflight: IntegrationDraftValidationResult | null = null;
      if (value) {
        const config = parseFirebaseWebConfig(firebaseWebConfigInput);
        preflight = await validateBeforeApply('firebase_messaging', { firebaseWebConfig: config });
      }
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.updatePushNotificationSettings(value);
      if (!result.available) throw new Error('The setting could not be confirmed. Push notifications remain disabled.');
      setPushEnabled(result.enabled);
      setPushConfigured(result.configured);
      setPushSettingAvailable(result.available);
      const notice = reset
        ? 'Push notifications were reset to the default disabled state.'
        : value
          ? 'The announcement push-delivery setting is enabled. Actual Firebase delivery is confirmed when an announcement reports successful sends.'
          : 'Push notifications have been disabled for announcements.';
      const preflightNotice = preflight ? ` ${preApplyValidationNotice(preflight)}` : '';
      if (reset) {
        const health = await validateSavedIntegrations(['firebase_messaging']);
        setPushNotice(`${notice}${preflightNotice} ${savedIntegrationSummary(health)}`);
      } else {
        setPushNotice(`${notice}${preflightNotice}`);
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The push notification setting could not be saved.';
      await loadPushNotifications();
      setPushError(message);
    } finally {
      setPushSaving(false);
    }
  };

  const saveFirebaseWebConfig = async () => {
    let config: FirebaseWebConfig;
    try {
      config = parseFirebaseWebConfig(firebaseWebConfigInput);
    } catch (caught) {
      setFirebaseWebConfigErrorMessage(caught instanceof Error ? caught.message : 'The Firebase web configuration is invalid.');
      setFirebaseWebConfigNotice('');
      return;
    }
    setFirebaseWebConfigSaving(true);
    setFirebaseWebConfigErrorMessage('');
    setFirebaseWebConfigNotice('');
    try {
      const preflight = await validateBeforeApply('firebase_messaging', { firebaseWebConfig: config });
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.saveFirebaseWebConfig(config);
      if (!result.available || !result.firebaseWebConfigAvailable || !result.firebaseWebConfigConfigured) {
        throw new Error('The Firebase web configuration could not be confirmed as saved.');
      }
      setFirebaseWebConfigInput(serializeFirebaseWebConfig(result.firebaseWebConfig || config));
      setFirebaseWebConfigConfigured(true);
      const statuses = await validateSavedIntegrations(['firebase_messaging']);
      setFirebaseWebConfigNotice(`Firebase web configuration saved. ${preApplyValidationNotice(preflight)} ${savedIntegrationSummary(statuses)}`);
    } catch (caught) {
      setFirebaseWebConfigErrorMessage(caught instanceof Error ? caught.message : 'Firebase web configuration could not be saved.');
    } finally {
      setFirebaseWebConfigSaving(false);
    }
  };

  const resetFirebaseWebConfig = async () => {
    setFirebaseWebConfigSaving(true);
    setFirebaseWebConfigErrorMessage('');
    setFirebaseWebConfigNotice('');
    try {
      const preflight = await validateBeforeApply('firebase_messaging', { firebaseWebConfig: defaultFirebaseWebConfig });
      if (!await requestSettingsChangeApproval()) return;
      const result = await eventApi.resetFirebaseWebConfig();
      if (!result.available || !result.firebaseWebConfigAvailable || result.firebaseWebConfigConfigured) {
        throw new Error('The Firebase web configuration could not be confirmed as reset.');
      }
      setFirebaseWebConfigInput(serializeFirebaseWebConfig(defaultFirebaseWebConfig));
      setFirebaseWebConfigConfigured(false);
      const statuses = await validateSavedIntegrations(['firebase_messaging']);
      setFirebaseWebConfigNotice(`Firebase web configuration reset. The frontend environment defaults will be used. ${preApplyValidationNotice(preflight)} ${savedIntegrationSummary(statuses)}`);
    } catch (caught) {
      setFirebaseWebConfigErrorMessage(caught instanceof Error ? caught.message : 'Firebase web configuration could not be reset.');
    } finally {
      setFirebaseWebConfigSaving(false);
    }
  };

  const resetCalendar = async () => {
    setCalendarSaving(true);
    setCalendarError('');
    setCalendarNotice('');
    try {
      const preflight = await validateBeforeApply('google_calendar', { clientId: googleClientIds.calendar });
      if (!await requestSettingsChangeApproval()) return;
      const calendarResult = await eventApi.updateGoogleCalendarSettings(true);
      if (!calendarResult.available) throw new Error('Google Calendar could not be restored to its default enabled state.');
      await loadCalendar();
      const health = await validateSavedIntegrations(['google_calendar']);
      setCalendarNotice(`Google Calendar was reset to its default enabled state. Its OAuth credentials and Admin authorization were preserved. ${preApplyValidationNotice(preflight)} ${savedIntegrationSummary(health)}`);
    } catch (caught) {
      setCalendarError(caught instanceof Error ? caught.message : 'Google Calendar could not be reset.');
      await loadCalendar();
    } finally {
      setCalendarSaving(false);
    }
  };

  const validateRecaptchaDraft = async () => {
    setRecaptchaError('');
    try {
      await runDraftValidation('recaptcha', { siteKey: recaptchaSiteKey });
    } catch (caught) {
      setRecaptchaError(caught instanceof Error ? caught.message : 'reCAPTCHA site key could not be validated.');
    }
  };

  const validateTileProviderDraft = async () => {
    setMapPickerError('');
    try {
      await runDraftValidation('map_tiles', { tileProviderApiKey });
    } catch (caught) {
      setMapPickerError(caught instanceof Error ? caught.message : 'Tile provider API key could not be validated.');
    }
  };

  const validateFirebaseDraft = async (configText = firebaseWebConfigInput) => {
    setFirebaseWebConfigErrorMessage('');
    try {
      const config = parseFirebaseWebConfig(configText);
      await runDraftValidation('firebase_messaging', { firebaseWebConfig: config });
    } catch (caught) {
      setFirebaseWebConfigErrorMessage(caught instanceof Error ? caught.message : 'Firebase web configuration could not be validated.');
    }
  };

  const emailCodeDialog = emailCodePurpose && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
    <form
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-settings-email-code-title"
      onSubmit={event => void submitEmailCode(event)}
      className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
    >
      <h2 id="admin-settings-email-code-title" className="text-lg font-bold text-[#10203B]">
        {emailCodePurpose === 'pin_reset' ? 'Verify PIN reset' : 'Confirm settings change'}
      </h2>
      <p className="mt-2 text-sm leading-6 text-[#64748B]">A one-time code was sent to the configured administrator email address. It expires in 10 minutes.</p>
      <label className="mt-5 block text-sm font-semibold text-[#334155]" htmlFor="admin-settings-email-code">Email verification code</label>
      <input
        id="admin-settings-email-code"
        className="mt-2 block w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
        value={emailCodeInput}
        onChange={event => setEmailCodeInput(event.target.value)}
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        required
      />
      {emailCodeError && <p role="alert" className="mt-3 text-sm text-rose-700">{emailCodeError}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] disabled:opacity-50" onClick={cancelEmailCode} disabled={emailCodeSaving}>Cancel</button>
        <button type="submit" className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={emailCodeSaving || !emailCodeInput.trim()}>
          {emailCodeSaving ? 'Verifying…' : 'Verify code'}
        </button>
      </div>
    </form>
  </div>;

  const apiHealthDialog = apiHealthOpen && <div
    className={`fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] transition-opacity duration-200 sm:p-6 ${apiHealthClosing ? 'opacity-0' : 'opacity-100'}`}
    role="presentation"
    onMouseDown={event => {
      if (event.target === event.currentTarget) closeApiHealth();
    }}
  >
    <div
      ref={apiHealthDialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-health-title"
      aria-describedby="api-health-description"
      tabIndex={-1}
      className={`flex max-h-[min(90vh,900px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/70 bg-[#FAF9F5] shadow-2xl transition-[transform,opacity] duration-200 ${apiHealthClosing ? 'translate-y-2 scale-[0.98] opacity-0' : 'translate-y-0 scale-100 opacity-100'}`}
    >
      <header className="flex items-start justify-between gap-4 border-b border-[#E2E3DF] bg-white px-4 py-4 sm:px-6">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#94A3B8]">Administrator diagnostics</p>
          <h2 id="api-health-title" className="mt-1 text-xl font-black text-[#10203B] sm:text-2xl">API Health</h2>
          <p id="api-health-description" className="mt-1 text-sm leading-5 text-[#64748B]">
            Safe provider checks. Credentials and private provider responses are never shown.
          </p>
        </div>
        <button
          ref={apiHealthCloseRef}
          type="button"
          className="shrink-0 rounded-lg p-2 text-[#64748B] transition hover:bg-slate-100 hover:text-[#10203B] focus:outline-none focus:ring-2 focus:ring-[#315A8A]"
          onClick={closeApiHealth}
          aria-label="Close API Health dialog"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="h-5 w-5">
            <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E3DF] bg-white px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2 text-sm text-[#64748B]" aria-live="polite">
          {integrationValidatingAll
            ? <><span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-[#315A8A] border-t-transparent" /> Validating all {integrationCards.length} integrations…</>
            : integrationLoading
              ? 'Refreshing current statuses…'
              : integrationNotice || 'Review the latest integration status or run a fresh check.'}
        </div>
        <button
          type="button"
          className="inline-flex items-center gap-2 rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#1E3A5F] focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
          onClick={() => void runAllIntegrationValidations()}
          disabled={integrationValidatingAll || integrationValidating !== null}
        >
          {integrationValidatingAll && <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />}
          {integrationValidatingAll ? 'Validating…' : 'Validate All'}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5" aria-busy={integrationValidatingAll || integrationLoading}>
        {integrationError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {integrationError}{' '}
          <button type="button" className="font-bold underline" onClick={() => void loadIntegrationStatuses()}>Retry</button>
        </p>}
        {integrationNotice && !integrationError && !integrationValidatingAll && <p
          role="status"
          className={`mb-3 rounded-lg border p-3 text-sm ${integrationNoticeTone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
        >{integrationNotice}</p>}
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {integrationCards.map(({ provider, name }) => {
            const status = integrationStatuses[provider];
            const checkedTime = status?.lastChecked ? new Date(status.lastChecked) : null;
            const validating = integrationValidatingAll || integrationValidating === provider;
            return <article
              key={provider}
              className={`flex min-w-0 flex-col rounded-xl border bg-white p-4 shadow-sm transition-shadow hover:shadow-md ${integrationValidatingAll ? 'border-[#CBD5E1]' : 'border-[#E2E3DF]'}`}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-bold leading-5 text-[#10203B]">{name}</h3>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${status ? integrationBadge(status.status) : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                  {validating && <span aria-hidden="true" className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-current border-t-transparent" />}
                  {validating ? 'Checking' : status?.status.replaceAll('_', ' ') || 'Not checked'}
                </span>
              </div>
              <p className="mt-2 text-xs text-[#475569]">
                {provider === 'recaptcha' ? 'Real-token verification: ' : 'Configuration: '}
                <strong>
                  {status
                    ? provider === 'recaptcha'
                      ? status.status === 'VALID' ? 'Verified' : 'Not yet verified'
                      : status.configured ? 'Ready' : 'Not ready'
                    : 'Unknown'}
                </strong>
              </p>
              {provider === 'firebase_messaging' && <p className="mt-1 text-xs text-[#475569]">
                Frontend config/VAPID: <strong>{firebaseWebConfigReady ? 'Ready' : 'Missing or invalid'}</strong>
              </p>}
              <p className="mt-2 flex-1 text-xs leading-5 text-[#64748B]">{status?.message || 'Integration status has not been loaded.'}</p>
              {status?.troubleshooting && <p className="mt-1 text-[11px] leading-4 text-[#64748B]">{status.troubleshooting}</p>}
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <span className="text-[10px] leading-4 text-[#64748B]">
                  Checked {checkedTime && !Number.isNaN(checkedTime.getTime()) ? checkedTime.toLocaleString() : 'never'}
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded-lg border border-[#CBD5E1] px-3 py-1.5 text-xs font-semibold text-[#334155] transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#315A8A] disabled:cursor-wait disabled:opacity-50"
                  onClick={() => void runIntegrationValidation(provider)}
                  disabled={integrationValidatingAll || integrationValidating !== null}
                >
                  {integrationValidating === provider ? 'Checking…' : 'Validate'}
                </button>
              </div>
            </article>;
          })}
        </div>
      </div>
    </div>
  </div>;

  if (!settingsUnlocked) return <>
    <main className="mx-auto mt-10 max-w-md rounded-2xl border border-[#E2E3DF] bg-white p-6 shadow-sm">
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#94A3B8]">Administrator settings</p>
      <h1 className="mt-1 text-2xl font-black text-[#10203B]">Settings access</h1>
      <p className="mt-2 text-sm leading-6 text-[#64748B]">Enter the administrator settings PIN to continue.</p>
      <form className="mt-5 space-y-3" onSubmit={event => void verifyPin(event)}>
        <label className="block text-sm font-semibold text-[#334155]" htmlFor="admin-settings-pin">Settings PIN</label>
        <input
          id="admin-settings-pin"
          className="block w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
          type="password"
          value={pinInput}
          onChange={event => setPinInput(event.target.value)}
          autoComplete="current-password"
          required
        />
        {pinError && <p role="alert" className="text-sm text-rose-700">{pinError}</p>}
        {pinResetNotice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{pinResetNotice}</p>}
        <button type="submit" className="w-full rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={accessSaving || !pinInput}>
          {accessSaving ? 'Verifying…' : 'Continue'}
        </button>
      </form>
      <button type="button" className="mt-4 text-sm font-semibold text-[#315A8A] underline disabled:opacity-50" onClick={() => void requestPinReset()} disabled={accessSaving}>
        Forgot or reset PIN?
      </button>
    </main>
    {emailCodeDialog}
  </>;

  return <>
    <section className="mt-6 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-[#94A3B8]">Administrator settings</p><h1 className="mt-1 text-2xl font-black text-[#10203B]">Settings</h1><p className="mt-2 text-sm text-[#64748B]">Persistent controls supported by the application. Google OAuth and reCAPTCHA are enforced by the backend.</p></div>
      <button
        ref={apiHealthTriggerRef}
        type="button"
        onClick={() => {
          setApiHealthClosing(false);
          setApiHealthOpen(true);
          if (!Object.keys(integrationStatuses).length && !integrationLoading) void loadIntegrationStatuses();
        }}
        className="inline-flex items-center gap-2 rounded-xl border border-[#CBD5E1] bg-white px-4 py-2.5 text-sm font-bold text-[#10203B] shadow-sm transition hover:border-[#94A3B8] hover:shadow focus:outline-none focus:ring-2 focus:ring-[#315A8A] focus:ring-offset-2"
        aria-haspopup="dialog"
        aria-expanded={apiHealthOpen}
      >
        <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${apiHealthIndicator.color}`} />
        API Health
        <span className="sr-only">: {apiHealthIndicator.label}</span>
      </button>
    </header>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">Google OAuth</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">Turning this off blocks Google identity flows. Password sign-in for Students, Faculty, and Admins remains available.</p>
      {oauthLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Loading settings…</p>
        : <label className="mt-5 flex items-center gap-3">
          <input type="checkbox" checked={oauthEnabled} disabled={oauthSaving || Boolean(oauthError)} onChange={event => void saveOauth(event.target.checked)} aria-label="Enable Google OAuth" />
          <span className="text-sm font-semibold text-[#334155]">{oauthEnabled ? 'Enabled' : 'Disabled'}</span>
          {!oauthReady && <span className="text-xs text-amber-700">Google Sign-in is not ready.</span>}
        </label>}
      <GoogleClientIdField
        provider="signin"
        value={googleClientIds.signin}
        source={googleClientIdSources.signin}
        loading={googleClientIdLoading.signin}
        saving={googleClientIdSaving !== null}
        error={googleClientIdErrors.signin}
        notice={googleClientIdNotices.signin}
        validation={draftValidationFor('google_oauth', { clientId: googleClientIds.signin })}
        validating={draftValidationInProgress === draftValidationKey('google_oauth', { clientId: googleClientIds.signin })}
        onChange={value => {
          setGoogleClientIds(previous => ({ ...previous, signin: value }));
          setGoogleClientIdErrors(previous => ({ ...previous, signin: '' }));
          setGoogleClientIdNotices(previous => ({ ...previous, signin: '' }));
        }}
        onValidate={() => void validateGoogleClientId('signin')}
        onSave={() => void saveGoogleClientId('signin')}
        onReset={() => void saveGoogleClientId('signin', true)}
        onRetry={() => void loadGoogleClientId('signin')}
      />
      {!oauthLoading && <div className="mt-4 space-y-2 text-xs leading-5 text-[#64748B]">
        <p>Credential configuration: <strong className={oauthConfigured ? 'text-emerald-700' : 'text-amber-700'}>{oauthConfigured ? 'Configured' : 'Missing CUSTOM_GOOGLE_CLIENT_ID'}</strong></p>
        <p>Sign-in readiness: <strong className={oauthReady ? 'text-emerald-700' : 'text-amber-700'}>{oauthReady ? 'Ready' : 'Incomplete; check the backend access policy and client ID'}</strong></p>
        <p>Authorization verification: <strong>{integrationStatuses.google_oauth?.status === 'VALID' ? 'Verified' : 'Not verified'}</strong>. A real Google ID-token sign-in is required to verify the flow.</p>
        <p>Sign-in uses <code>CUSTOM_GOOGLE_CLIENT_ID</code> by default, provided to the Identity Services popup. This ID-token flow requires no client secret. Drive and Calendar use separate backend-only credentials.</p>
      </div>}
      {oauthError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{oauthError} <button className="ml-2 font-bold underline" onClick={() => void loadOauth()}>Retry</button></p>}
      {oauthNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.google_oauth?.status, oauthNotice)}`}>{oauthNotice}</p>}
    </div>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">Google Calendar</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">Connect an Admin account with edit access to the institution’s shared Google Calendar. Newly saved and edited events sync there without creating duplicates.</p>
      <p className="mt-2 text-xs leading-5 text-[#64748B]">Calendar uses its own <code>GOOGLE_CALENDAR_CLIENT_ID</code> default, matching backend-only <code>GOOGLE_CALENDAR_CLIENT_SECRET</code>, and <code>GOOGLE_CALENDAR_REDIRECT_URI</code>. Register the callback path <code>/api/auth/google/calendar/callback/</code> on this client.</p>
      <GoogleClientIdField
        provider="calendar"
        value={googleClientIds.calendar}
        source={googleClientIdSources.calendar}
        secretSource={googleClientSecretSources.calendar}
        secretDraft={googleClientSecretDrafts.calendar}
        credentialCheckMessage={googleCredentialCheckMessages.calendar}
        verifyingCredentials={googleCredentialCheckInProgress === 'calendar'}
        loading={googleClientIdLoading.calendar}
        saving={googleClientIdSaving !== null}
        error={googleClientIdErrors.calendar}
        notice={googleClientIdNotices.calendar}
        validation={draftValidationFor('google_calendar', { clientId: googleClientIds.calendar })}
        validating={draftValidationInProgress === draftValidationKey('google_calendar', { clientId: googleClientIds.calendar })}
        onChange={value => {
          setGoogleClientIds(previous => ({ ...previous, calendar: value }));
          setGoogleClientIdErrors(previous => ({ ...previous, calendar: '' }));
          setGoogleClientIdNotices(previous => ({ ...previous, calendar: '' }));
          setGoogleCredentialCheckMessages(previous => ({ ...previous, calendar: '' }));
        }}
        onSecretChange={value => changeGoogleClientSecret('calendar', value)}
        onValidate={() => void validateGoogleClientId('calendar')}
        onSave={() => void saveGoogleClientId('calendar')}
        onReset={() => void saveGoogleClientId('calendar', true)}
        onRemoveSecret={() => void saveGoogleClientId('calendar', false, true)}
        onVerifyCredentials={() => void checkGoogleCredentials('calendar')}
        onRetry={() => void loadGoogleClientId('calendar')}
      />
      {!calendarLoading && !calendarIdConfigured && <p role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-800">Set <code>GOOGLE_CALENDAR_ID</code> in the backend environment to the shared institutional Calendar ID, then restart the backend. Share that calendar with the intended <code>@buksu.edu.ph</code> users or Workspace group; include separately managed Student/Faculty domains if applicable. Until configured, events remain in the app and are not synced to an Admin’s private calendar.</p>}
      {calendarLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Checking Calendar connection…</p>
        : <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={calendarEnabled} disabled={calendarSaving || !calendarSettingAvailable} onChange={event => void saveCalendar(event.target.checked)} aria-label="Enable Google Calendar" />
            <span className="text-sm font-semibold text-[#334155]">{calendarEnabled ? 'Enabled' : 'Disabled'}</span>
          </label>
          <span className={`text-sm font-semibold ${calendarConnected ? 'text-emerald-700' : 'text-[#334155]'}`}>
            Authorization: {calendarReconnectRequired ? 'Reconnect required' : integrationStatuses.google_calendar?.status === 'VALID' ? 'Verified' : calendarConnected ? 'Connected, not verified' : 'Not connected'}
          </span>
          <span className={`text-xs font-semibold ${calendarConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
            Credential configuration: {calendarConfigured ? 'Ready' : `Incomplete${calendarMissing.length ? ` (${calendarMissing.join(', ')})` : ''}`}
          </span>
          {calendarReconnectRequired && <span className="text-xs font-semibold text-amber-700">Reconnect required</span>}
          {(!calendarConnected || calendarReconnectRequired) && calendarConfigured && <a
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F]"
            href={eventApi.googleCalendarAuthorizeUrl()}
            onClick={connectGoogleCalendar}
          >
            {calendarReconnectRequired ? 'Reconnect Google Calendar' : 'Connect Google Calendar'}
          </a>}
        </div>}
      <button
        type="button"
        className="mt-4 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
        onClick={() => void resetCalendar()}
        disabled={calendarLoading || calendarSaving}
      >
        Reset Google Calendar to default
      </button>
      {calendarError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{calendarError} <button className="ml-2 font-bold underline" onClick={() => void loadCalendar()}>Retry</button></p>}
      {calendarNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.google_calendar?.status, calendarNotice)}`}>{calendarNotice}</p>}
    </div>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">Google Drive attendance reports</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">Allow Admins to save the existing Student and Faculty attendance PDFs privately to the Google Drive account they authorize. Drive uses its own <code>GOOGLE_DRIVE_CLIENT_ID</code> default, matching backend-only <code>GOOGLE_DRIVE_CLIENT_SECRET</code>, and <code>GOOGLE_DRIVE_REDIRECT_URI</code>. Register the exact full redirect URI on the Authorized redirect URIs list for the Web OAuth client whose ID this integration uses. For local development, the configured URI is <code>http://localhost:8000/api/auth/google/drive/callback/</code>; scheme, host, port, path, and trailing slash must match exactly. Google Error 400 <code>redirect_uri_mismatch</code> must be corrected in Google Cloud Console, not by changing the institutional account’s access policy.</p>
      <GoogleClientIdField
        provider="drive"
        value={googleClientIds.drive}
        source={googleClientIdSources.drive}
        secretSource={googleClientSecretSources.drive}
        secretDraft={googleClientSecretDrafts.drive}
        credentialCheckMessage={googleCredentialCheckMessages.drive}
        verifyingCredentials={googleCredentialCheckInProgress === 'drive'}
        loading={googleClientIdLoading.drive}
        saving={googleClientIdSaving !== null}
        error={googleClientIdErrors.drive}
        notice={googleClientIdNotices.drive}
        validation={draftValidationFor('google_drive', { clientId: googleClientIds.drive })}
        validating={draftValidationInProgress === draftValidationKey('google_drive', { clientId: googleClientIds.drive })}
        onChange={value => {
          setGoogleClientIds(previous => ({ ...previous, drive: value }));
          setGoogleClientIdErrors(previous => ({ ...previous, drive: '' }));
          setGoogleClientIdNotices(previous => ({ ...previous, drive: '' }));
          setGoogleCredentialCheckMessages(previous => ({ ...previous, drive: '' }));
        }}
        onSecretChange={value => changeGoogleClientSecret('drive', value)}
        onValidate={() => void validateGoogleClientId('drive')}
        onSave={() => void saveGoogleClientId('drive')}
        onReset={() => void saveGoogleClientId('drive', true)}
        onRemoveSecret={() => void saveGoogleClientId('drive', false, true)}
        onVerifyCredentials={() => void checkGoogleCredentials('drive')}
        onRetry={() => void loadGoogleClientId('drive')}
      />
      {driveLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Checking Drive connection…</p>
        : <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-3">
            <input type="checkbox" checked={driveEnabled} disabled={driveSaving || !driveSettingAvailable || (!driveConfigured && !driveEnabled)} onChange={event => void saveGoogleDrive(event.target.checked)} aria-label="Enable Google Drive report uploads" />
            <span className="text-sm font-semibold text-[#334155]">{driveEnabled ? 'Enabled' : 'Disabled'}</span>
          </label>
          <span className={`text-sm font-semibold ${driveConnected ? 'text-emerald-700' : 'text-[#334155]'}`}>
            Authorization: {driveReconnectRequired ? 'Reconnect required' : integrationStatuses.google_drive?.status === 'VALID' ? 'Verified' : driveConnected ? 'Connected, not verified' : 'Not connected'}
          </span>
          <span className={`text-xs font-semibold ${driveConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
            Credential configuration: {driveConfigured ? 'Ready' : `Incomplete${driveMissing.length ? ` (${driveMissing.join(', ')})` : ''}`}
          </span>
          {driveReconnectRequired && <span className="text-xs font-semibold text-amber-700">Reconnect required</span>}
          {driveConfigured && <a
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F]"
            href={eventApi.googleDriveAuthorizeUrl()}
            onClick={connectGoogleDrive}
          >
            {driveConnected || driveReconnectRequired ? 'Reconnect Google Drive' : 'Connect Google Drive'}
          </a>}
        </div>}
      {!driveLoading && <div>
        <p className="mt-3 text-xs leading-5 text-[#64748B]">Drive authorization requests only the least-privilege <code>drive.file</code> scope. Reset disables Drive uploads and removes only this Admin’s saved Drive authorization; it does not affect Calendar.</p>
        <button
          type="button"
          className="mt-4 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void resetGoogleDrive()}
          disabled={driveSaving || (!driveEnabled && !driveConnected)}
        >
          Reset / Disconnect Google Drive
        </button>
      </div>}
      {driveError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{driveError} <button className="ml-2 font-bold underline" onClick={() => void loadGoogleDrive()}>Retry</button></p>}
      {driveNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.google_drive?.status, driveNotice)}`}>{driveNotice}</p>}
    </div>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">reCAPTCHA on login</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">When enabled, users must complete the reCAPTCHA v2 Checkbox before password sign-in. The saved Admin site key is active; VITE_RECAPTCHA_SITE_KEY is used only when no Admin override is saved.</p>
      {recaptchaLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Loading settings…</p>
        : <label className="mt-5 flex items-center gap-3">
          <input type="checkbox" checked={recaptchaEnabled} disabled={recaptchaSaving || Boolean(recaptchaError) || (!recaptchaConfigured && !recaptchaEnabled)} onChange={event => void saveRecaptcha(event.target.checked)} aria-label="Enable reCAPTCHA on login" />
          <span className="text-sm font-semibold text-[#334155]">{recaptchaEnabled ? 'Enabled' : 'Disabled'}</span>
          {!recaptchaConfigured && <span className="text-xs text-amber-700">Site key or backend secret is missing.</span>}
        </label>}
      {!recaptchaLoading && <div className="mt-5">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm font-semibold text-[#334155]" htmlFor="recaptcha-site-key">
            reCAPTCHA site key
            <input
              id="recaptcha-site-key"
              className="mt-2 block w-full min-w-0 rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-normal text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
              type="password"
              value={recaptchaSiteKey}
              onChange={event => setRecaptchaSiteKey(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              disabled={recaptchaSaving}
              aria-label="reCAPTCHA site key"
            />
          </label>
          <label className="block text-sm font-semibold text-[#334155]" htmlFor="recaptcha-secret-key">
            <span className="flex items-center justify-between gap-2">
              <span>Secret key</span>
              <span className="rounded-full border border-[#CBD5E1] bg-slate-50 px-2 py-1 text-[10px] font-bold text-[#475569]">
                {recaptchaSecretSource === 'admin'
                  ? 'Configured (admin)'
                  : recaptchaSecretSource === 'env' ? 'Configured (.env)' : 'Not configured'}
              </span>
            </span>
            <input
              id="recaptcha-secret-key"
              className="mt-2 block w-full min-w-0 rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-normal text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
              type="password"
              value={recaptchaSecretDraft}
              onChange={event => setRecaptchaSecretDraft(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              disabled={recaptchaSaving}
              aria-label="reCAPTCHA secret key"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void validateRecaptchaDraft()}
            disabled={recaptchaSaving || draftValidationInProgress !== null}
          >
            {draftValidationInProgress === draftValidationKey('recaptcha', { siteKey: recaptchaSiteKey }) ? 'Validating…' : 'Validate site key'}
          </button>
          <button
            type="button"
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F] disabled:opacity-50"
            onClick={() => void saveRecaptcha(recaptchaEnabled, recaptchaSiteKey, false, recaptchaSecretDraft.trim() ? recaptchaSecretDraft : undefined)}
            disabled={recaptchaSaving}
          >
            Save
          </button>
        </div>
        {(() => {
          const validation = draftValidationFor('recaptcha', { siteKey: recaptchaSiteKey });
          return validation && <p
            role="status"
            className={`mt-3 rounded-lg border p-3 text-xs leading-5 ${settingsNoticeClass(validation.status, validation.message)}`}
          >
            Validation: {validation.status.replaceAll('_', ' ')} — {validation.message}
          </p>;
        })()}
        <p className="mt-2 text-xs leading-5 text-[#64748B]">
          The secret is write-only and stored encrypted. Configure <code>EVENT_QR_ENCRYPTION_KEY</code> on the backend before saving it. The <code>RECAPTCHA_SECRET_KEY</code> environment value is used as a fallback. Secret presence does not prove the pair is valid; only a successful real login CAPTCHA verification does.
          {recaptchaSecretConfigured && <> The backend reports that a secret is present, but the pair still requires real-token verification.</>}
        </p>
        {recaptchaSecretSource === 'admin' && <button
          type="button"
          className="mt-3 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void saveRecaptcha(recaptchaEnabled, recaptchaSiteKey, false, '')}
          disabled={recaptchaSaving || Boolean(recaptchaError)}
        >
          Remove saved secret
        </button>}
        {recaptchaSiteKey.trim() !== recaptchaLoadedSiteKey.trim()
          && !recaptchaSecretDraft.trim()
          && recaptchaSecretSource === 'missing'
          && <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            No secret is configured. Changing the site key without its matching secret may cause login verification to fail.
          </p>}
        <button
          type="button"
          className="mt-3 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void saveRecaptcha(recaptchaEnabled, '', true)}
          disabled={recaptchaSaving || Boolean(recaptchaError)}
        >
          Reset to default
        </button>
      </div>}
      {recaptchaError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{recaptchaError} <button className="ml-2 font-bold underline" onClick={() => void loadRecaptcha()}>Retry</button></p>}
      {recaptchaNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.recaptcha?.status, recaptchaNotice)}`}>{recaptchaNotice}</p>}
    </div>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">Read-only event location map preview</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">When enabled, the event form shows a map only after a GPS reading is accepted and confirmed with Use my current location. Map clicks and place search cannot set coordinates; saved venues provide names only. When disabled, event coordinates can still be captured and confirmed, but the map preview is hidden.</p>
      {mapPickerLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Loading settings…</p>
        : <label className="mt-5 flex items-center gap-3">
          <input type="checkbox" checked={mapPickerEnabled} disabled={mapPickerSaving || Boolean(mapPickerError)} onChange={event => void saveMapPicker(event.target.checked)} aria-label="Enable event location map preview" />
          <span className="text-sm font-semibold text-[#334155]">{mapPickerEnabled ? 'Enabled' : 'Disabled'}</span>
        </label>}
      {!mapPickerLoading && <div className="mt-5">
        <label className="block text-sm font-semibold text-[#334155]" htmlFor="tile-provider-api-key">Tile provider API key</label>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            id="tile-provider-api-key"
            className="min-w-0 flex-1 rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
            type="password"
            value={tileProviderApiKey}
            onChange={event => setTileProviderApiKey(event.target.value)}
            placeholder={tileProviderKeyConfigured ? 'A key is saved; enter a new key to replace it' : 'Enter a key only if your tile provider requires one'}
            autoComplete="new-password"
            spellCheck={false}
            disabled={mapPickerSaving}
          />
          <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void validateTileProviderDraft()}
            disabled={mapPickerSaving || draftValidationInProgress !== null}
          >
            {draftValidationInProgress === draftValidationKey('map_tiles', { tileProviderApiKey }) ? 'Validating…' : 'Validate tile provider key'}
          </button>
          <button
            type="button"
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F] disabled:opacity-50"
            onClick={() => void saveTileProviderApiKey()}
            disabled={mapPickerSaving || !tileProviderApiKey.trim()}
          >
            Save tile provider key
          </button>
        </div>
        {draftValidationFor('map_tiles', { tileProviderApiKey }) && <p
          role="status"
          className={`mt-3 rounded-lg border p-3 text-xs leading-5 ${settingsNoticeClass(draftValidationFor('map_tiles', { tileProviderApiKey })?.status, draftValidationFor('map_tiles', { tileProviderApiKey })?.message)}`}
        >
          Validation: {draftValidationFor('map_tiles', { tileProviderApiKey })?.status.replaceAll('_', ' ')} — {draftValidationFor('map_tiles', { tileProviderApiKey })?.message}
        </p>}
        <p className="mt-2 text-xs leading-5 text-[#64748B]">The current OpenStreetMap tiles need no API key. Any key entered is encrypted on the server and is not sent to OpenStreetMap.</p>
        {tileProviderKeyConfigured && <p className="mt-2 text-xs font-semibold text-emerald-700">A tile provider API key is saved.</p>}
        {tileProviderKeyConfigured && <button
          type="button"
          className="mt-3 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void saveTileProviderApiKey('')}
          disabled={mapPickerSaving || Boolean(mapPickerError)}
        >
          Clear tile provider key
        </button>}
      </div>}
      {!mapPickerLoading && <button
        type="button"
        className="mt-4 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
        onClick={() => void saveMapPicker(false, true)}
        disabled={mapPickerSaving || Boolean(mapPickerError)}
      >
        Reset venue map picker to default
      </button>}
      {mapPickerError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{mapPickerError} <button className="ml-2 font-bold underline" onClick={() => void loadMapPicker()}>Retry</button></p>}
      {mapPickerNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(tileProviderKeyConfigured ? 'PENDING' : undefined, mapPickerNotice)}`}>{mapPickerNotice}</p>}
    </div>

    <div className="max-w-3xl rounded-2xl border border-[#E2E3DF] bg-white p-5 shadow-sm">
      <h2 className="font-bold text-[#10203B]">Firebase Cloud Messaging</h2>
      <p className="mt-1 text-sm leading-6 text-[#64748B]">When enabled, Firebase sends browser push notifications for announcements to opted-in Students and Faculty. Disabling delivery preserves their registrations.</p>
      {pushLoading ? <p role="status" className="mt-4 text-sm text-[#64748B]">Loading settings…</p>
        : <label className="mt-5 flex items-center gap-3">
          <input type="checkbox" checked={pushEnabled} disabled={pushSaving || !pushSettingAvailable || ((!pushConfigured || !firebaseWebConfigReady) && !pushEnabled)} onChange={event => void savePushNotifications(event.target.checked)} aria-label="Enable Firebase Cloud Messaging" />
          <span className="text-sm font-semibold text-[#334155]">{pushEnabled ? 'Enabled' : 'Disabled'}</span>
          {!pushConfigured && <span className="text-xs text-amber-700">Firebase service-account credentials or token encryption key are missing from the backend environment.</span>}
          {!firebaseWebConfigReady && <span className="text-xs text-amber-700">Firebase web config or VAPID public key is missing or invalid.</span>}
        </label>}
      {!pushLoading && pushEnabled && pushConfigured && firebaseWebConfigReady && <p role="status" className="mt-3 text-xs text-[#64748B]">Delivery is enabled and configuration is present. Successful delivery is verified per announcement in its delivery result; this page does not send a test notification.</p>}
      {!pushLoading && <div className="mt-5 border-t border-[#E2E3DF] pt-5">
        <label className="block text-sm font-semibold text-[#334155]" htmlFor="firebase-web-configuration">Firebase Web Configuration</label>
        <p className="mt-1 text-xs leading-5 text-[#64748B]">Paste the Firebase web config object from Project settings → General, and add its VAPID public key as a <code>vapidKey</code> property. Required public values include the API key, project ID, sender ID, app ID, and VAPID key. Auth domain and storage bucket are optional.</p>
        <input
          id="firebase-web-configuration"
          className="mt-2 block w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-normal text-[#10203B] outline-none focus:border-[#315A8A] focus:ring-2 focus:ring-[#315A8A]/20"
          type="password"
          value={firebaseWebConfigInput}
          onChange={event => setFirebaseWebConfigInput(event.target.value)}
          placeholder={'{"apiKey":"...","projectId":"...","messagingSenderId":"...","appId":"...","vapidKey":"..."}'}
          autoComplete="new-password"
          spellCheck={false}
          disabled={firebaseWebConfigSaving}
        />
        <p className="mt-2 text-xs leading-5 text-[#64748B]">Only public browser configuration is accepted. Never paste Firebase service-account JSON, private keys, or the backend token-encryption key.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void validateFirebaseDraft()}
            disabled={firebaseWebConfigSaving || draftValidationInProgress !== null}
          >
            {draftValidationInProgress === firebaseDraftValidationKey ? 'Validating…' : 'Validate Firebase configuration'}
          </button>
          <button
            type="button"
            className="rounded-lg bg-[#10203B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1E3A5F] disabled:opacity-50"
            onClick={() => void saveFirebaseWebConfig()}
            disabled={firebaseWebConfigSaving}
          >
            Save Firebase web configuration
          </button>
          <button
            type="button"
            className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void resetFirebaseWebConfig()}
            disabled={firebaseWebConfigSaving}
          >
            Reset Firebase web configuration to default
          </button>
        </div>
        {firebaseDraftValidation && <p
          role="status"
          className={`mt-3 rounded-lg border p-3 text-xs leading-5 ${settingsNoticeClass(firebaseDraftValidation.status, firebaseDraftValidation.message)}`}
        >
          Validation: {firebaseDraftValidation.status.replaceAll('_', ' ')} — {firebaseDraftValidation.message}
        </p>}
        {firebaseWebConfigConfigured
          ? <p className="mt-2 text-xs font-semibold text-emerald-700">Firebase web configuration is saved in Admin Settings.</p>
          : firebaseWebConfigReady
            ? <p className="mt-2 text-xs font-semibold text-slate-600">Using complete frontend environment defaults until a value is saved here.</p>
            : <p className="mt-2 text-xs font-semibold text-amber-700">Frontend environment defaults are incomplete; provide a complete config above to enable push notifications.</p>}
      </div>}
      {!pushLoading && <button
        type="button"
        className="mt-4 rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-semibold text-[#334155] hover:bg-slate-50 disabled:opacity-50"
        onClick={() => void savePushNotifications(false, true)}
        disabled={pushSaving || !pushSettingAvailable || Boolean(pushError) || !pushEnabled}
      >
        Reset Firebase Cloud Messaging to default
      </button>}
      {firebaseWebConfigErrorMessage && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{firebaseWebConfigErrorMessage}</p>}
      {firebaseWebConfigNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.firebase_messaging?.status, firebaseWebConfigNotice)}`}>{firebaseWebConfigNotice}</p>}
      {pushError && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{pushError} <button className="ml-2 font-bold underline" onClick={() => void loadPushNotifications()}>Retry</button></p>}
      {pushNotice && <p role="status" className={`mt-4 rounded-lg border p-3 text-sm ${settingsNoticeClass(integrationStatuses.firebase_messaging?.status, pushNotice)}`}>{pushNotice}</p>}
    </div>
    </section>
    {emailCodeDialog}
    {apiHealthDialog}
  </>;
}
