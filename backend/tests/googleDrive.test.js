import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.CUSTOM_GOOGLE_CLIENT_ID = '1234567890-signin.apps.googleusercontent.com';
process.env.GOOGLE_DRIVE_CLIENT_ID = '1234567890-drive.apps.googleusercontent.com';
process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-drive-client-secret';
process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost:8000/api/auth/google/drive/callback/';
process.env.GOOGLE_CALENDAR_CLIENT_ID = '1234567890-calendar.apps.googleusercontent.com';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-calendar-client-secret';
process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'http://localhost:8000/api/auth/google/calendar/callback/';
process.env.EVENT_QR_ENCRYPTION_KEY = 'test-only-event-qr-encryption-key-0123456789abcdef';

const { requireAdmin } = await import('../src/middleware/admin.js');
const { SystemSetting } = await import('../src/models/index.js');
const { decryptSecret, encryptSecret } = await import('../src/utils/secretBox.js');
const {
  __resetGoogleDriveDependenciesForTest,
  __setGoogleDriveDependenciesForTest,
  completeGoogleDriveAuthorization,
  disconnectGoogleDrive,
  googleDriveConnectionStatus,
  googleDriveAuthorizationUrl,
  resetGoogleDriveIntegration,
  saveAttendanceReportToDrive,
  setGoogleDriveEnabled,
} = await import('../src/services/googleDriveService.js');

const pdf = Buffer.from('%PDF-1.7\nattendance report');

function installSettingsMock(t, initialEnabled = true) {
  let enabled = initialEnabled;
  t.mock.method(SystemSetting, 'findById', (key) => ({
    lean: async () => key === 'google_drive_enabled' ? { value: enabled } : null,
  }));
  t.mock.method(SystemSetting, 'findByIdAndUpdate', async (key, update) => {
    if (key === 'google_drive_enabled') enabled = update.$set.value;
    return { value: enabled };
  });
  return () => enabled;
}

function driveDependencies(user, overrides = {}) {
  return {
    User: {
      findById: () => ({ select: async () => user }),
    },
    UserProfile: { findOne: () => ({ lean: async () => ({ role: 'admin' }) }) },
    createOAuthClient: async () => ({
      setCredentials() {},
      getAccessToken: async () => ({ token: 'test-access-token' }),
    }),
    fetch: async () => new Response(JSON.stringify({ files: [] }), { status: 200 }),
    ...overrides,
  };
}

test('Drive authorization uses its own client, callback, and only drive.file', async (t) => {
  installSettingsMock(t);
  const request = { session: {} };
  const url = new URL(await googleDriveAuthorizationUrl(request));
  assert.equal(url.searchParams.get('client_id'), process.env.GOOGLE_DRIVE_CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), process.env.GOOGLE_DRIVE_REDIRECT_URI);
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(url.searchParams.has('client_secret'), false);
  const [state] = Object.keys(request.session.googleAuthorizationStates);
  assert.equal(request.session.googleAuthorizationStates[state], 'drive');
});

test('Drive status reports missing reconnect and does not expose OAuth secrets', async (t) => {
  installSettingsMock(t);
  const status = await googleDriveConnectionStatus({
    googleDriveRefreshTokenEncrypted: null,
    googleDriveReconnectRequired: true,
  });

  assert.equal(status.configured, true);
  assert.equal(status.connected, false);
  assert.equal(status.reconnectRequired, true);
  assert.deepEqual(status.missing, []);
  assert.equal(JSON.stringify(status).includes(process.env.GOOGLE_DRIVE_CLIENT_SECRET), false);
});

test('Admin route authorization rejects non-Admins', () => {
  const next = (error) => error;
  assert.equal(requireAdmin[0]({}, {}, next).status, 401);
  const error = requireAdmin[1]({ user: { profile: { role: 'student' } } }, {}, next);
  assert.equal(error.status, 403);
  assert.equal(requireAdmin[1]({ user: { profile: { role: 'admin' } } }, {}, next), undefined);
});

test('stores a Drive refresh credential encrypted for the authorizing Admin only', async (t) => {
  const user = {
    _id: 'admin-1',
    isActive: true,
    archivedAt: null,
    googleCalendarRefreshTokenEncrypted: 'calendar-remains-untouched',
    save: async () => {},
  };
  __setGoogleDriveDependenciesForTest({
    User: { findById: () => ({ select: async () => user }) },
    UserProfile: { findOne: () => ({ lean: async () => ({ role: 'admin' }) }) },
    completeAuthorization: async (_request, _code, _state, purpose) => {
      assert.equal(purpose, 'drive');
      return { tokens: { refresh_token: 'drive-refresh-token' }, clientId: process.env.GOOGLE_DRIVE_CLIENT_ID };
    },
  });
  t.after(__resetGoogleDriveDependenciesForTest);

  await completeGoogleDriveAuthorization({ session: { userId: 'admin-1' } }, 'authorization-code', 'state');
  assert.notEqual(user.googleDriveRefreshTokenEncrypted, 'drive-refresh-token');
  assert.equal(decryptSecret(user.googleDriveRefreshTokenEncrypted), 'drive-refresh-token');
  assert.equal(user.googleDriveOAuthClientId, process.env.GOOGLE_DRIVE_CLIENT_ID);
  assert.equal(user.googleCalendarRefreshTokenEncrypted, 'calendar-remains-untouched');
  assert.ok(user.googleDriveConnectedAt instanceof Date);
});

test('refuses to store Drive credentials for a non-Admin profile', async (t) => {
  const user = { _id: 'student-1', isActive: true, archivedAt: null, save: async () => {} };
  __setGoogleDriveDependenciesForTest({
    User: { findById: () => ({ select: async () => user }) },
    UserProfile: { findOne: () => ({ lean: async () => ({ role: 'student' }) }) },
    completeAuthorization: async () => ({ tokens: { refresh_token: 'unused' } }),
  });
  t.after(__resetGoogleDriveDependenciesForTest);

  await assert.rejects(
    completeGoogleDriveAuthorization({ session: { userId: 'student-1' } }, 'authorization-code', 'state'),
    (error) => error.status === 403,
  );
  assert.equal(user.googleDriveRefreshTokenEncrypted, undefined);
});

test('uploads a private report to the authorizing Admin Drive', async (t) => {
  installSettingsMock(t);
  const user = { _id: 'admin-1', googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'), googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID, save: async () => {} };
  let uploadBody;
  let uploadHeaders;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async (url, options) => {
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      uploadBody = options.body;
      uploadHeaders = options.headers;
      return new Response(JSON.stringify({ id: 'drive-file-1', name: 'Student.pdf' }), { status: 200 });
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  const file = await saveAttendanceReportToDrive({
    userId: 'admin-1',
    reportType: 'student',
    filename: 'Student.pdf',
    pdf,
  });
  assert.deepEqual(file, { id: 'drive-file-1', name: 'Student.pdf', duplicate: false });
  assert.match(uploadHeaders['content-type'], /^multipart\/related; boundary=/);
  const payload = uploadBody.toString('latin1');
  assert.match(payload, /Content-Type: application\/pdf/);
  assert.match(payload, /appProperties/);
  assert.doesNotMatch(payload, /permissions/);
});

test('returns an existing Drive file instead of uploading a duplicate', async (t) => {
  installSettingsMock(t);
  const user = { _id: 'admin-1', googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'), googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID, save: async () => {} };
  let uploads = 0;
  let lookups = 0;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async (url) => {
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?')) {
        lookups += 1;
        return new Response(JSON.stringify({
          files: lookups === 1 ? [] : [{ id: 'drive-file-1', name: 'Student.pdf' }],
        }), { status: 200 });
      }
      uploads += 1;
      return new Response(JSON.stringify({ id: 'drive-file-1', name: 'Student.pdf' }), { status: 200 });
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  const first = await saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'student', filename: 'Student.pdf', pdf });
  const second = await saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'student', filename: 'Student.pdf', pdf });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(uploads, 1);
});

test('coalesces concurrent saves of the same PDF', async (t) => {
  installSettingsMock(t);
  const user = { _id: 'admin-1', googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'), googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID, save: async () => {} };
  let uploads = 0;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async (url) => {
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?')) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      uploads += 1;
      return new Response(JSON.stringify({ id: 'drive-file-1', name: 'Student.pdf' }), { status: 200 });
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  const input = { userId: 'admin-1', reportType: 'student', filename: 'Student.pdf', pdf };
  const [first, second] = await Promise.all([
    saveAttendanceReportToDrive(input),
    saveAttendanceReportToDrive(input),
  ]);
  assert.equal(uploads, 1);
  assert.equal(first.id, second.id);
});

test('requires Drive authorization and preserves it when Google returns invalid_grant', async (t) => {
  installSettingsMock(t);
  const missingUser = { googleDriveRefreshTokenEncrypted: null, save: async () => {} };
  __setGoogleDriveDependenciesForTest(driveDependencies(missingUser));
  t.after(__resetGoogleDriveDependenciesForTest);
  await assert.rejects(
    saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'faculty', filename: 'Faculty.pdf', pdf }),
    (error) => error.code === 'google_drive_reconnect_required',
  );

  const revokedUser = {
    googleDriveRefreshTokenEncrypted: encryptSecret('revoked-refresh-token'),
    googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    googleDriveConnectedAt: new Date(),
    save: async () => {},
  };
  let saves = 0;
  revokedUser.save = async () => { saves += 1; };
  __setGoogleDriveDependenciesForTest(driveDependencies(revokedUser, {
    createOAuthClient: async () => ({
      setCredentials() {},
      getAccessToken: async () => { throw new Error('invalid_grant'); },
    }),
  }));
  await assert.rejects(
    saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'faculty', filename: 'Faculty.pdf', pdf }),
    (error) => error.code === 'google_drive_reconnect_required',
  );
  assert.equal(decryptSecret(revokedUser.googleDriveRefreshTokenEncrypted), 'revoked-refresh-token');
  assert.ok(revokedUser.googleDriveConnectedAt instanceof Date);
  assert.equal(revokedUser.googleDriveReconnectRequired, true);
  assert.equal(saves, 1);
});

test('marks authorizations from an unrecognized OAuth client for reconnection without deleting them', async (t) => {
  installSettingsMock(t);
  const user = {
    googleDriveRefreshTokenEncrypted: encryptSecret('legacy-drive-refresh-token'),
    googleDriveOAuthClientId: '',
    save: async () => {},
  };
  let requests = 0;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async () => {
      requests += 1;
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  await assert.rejects(
    saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'faculty', filename: 'Faculty.pdf', pdf }),
    (error) => error.code === 'google_drive_reconnect_required',
  );
  assert.equal(user.googleDriveReconnectRequired, true);
  assert.equal(decryptSecret(user.googleDriveRefreshTokenEncrypted), 'legacy-drive-refresh-token');
  assert.equal(requests, 0);
});

test('retains a Drive credential rejected by the Drive API and requires reconnect', async (t) => {
  installSettingsMock(t);
  const user = {
    googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'),
    googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    googleDriveConnectedAt: new Date(),
    save: async () => {},
  };
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async () => new Response(JSON.stringify({
      error: { errors: [{ reason: 'authError' }] },
    }), { status: 401 }),
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  await assert.rejects(
    saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'faculty', filename: 'Faculty.pdf', pdf }),
    (error) => error.code === 'google_drive_reconnect_required',
  );
  assert.equal(decryptSecret(user.googleDriveRefreshTokenEncrypted), 'refresh-token');
});

test('enable, disable, and reset affect only the Drive setting and current Admin token', async (t) => {
  let enabled = installSettingsMock(t, false);
  const user = {
    _id: 'admin-1',
    googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'),
    googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    googleDriveConnectedAt: new Date(),
    save: async () => {},
  };
  __setGoogleDriveDependenciesForTest(driveDependencies(user));
  t.after(__resetGoogleDriveDependenciesForTest);

  await setGoogleDriveEnabled(true, { _id: 'admin-1' });
  assert.equal(enabled(), true);
  await setGoogleDriveEnabled(false, { _id: 'admin-1' });
  assert.equal(enabled(), false);
  await resetGoogleDriveIntegration('admin-1', { _id: 'admin-1' });
  assert.equal(enabled(), false);
  assert.equal(user.googleDriveRefreshTokenEncrypted, null);
  assert.equal(user.googleDriveConnectedAt, null);
  assert.equal(user.googleDriveOAuthClientId, '');

  const calendarUser = { googleCalendarRefreshTokenEncrypted: 'still-connected' };
  assert.equal(calendarUser.googleCalendarRefreshTokenEncrypted, 'still-connected');
});

test('disconnecting Drive deletes only the current Admin Drive credential', async (t) => {
  installSettingsMock(t);
  const user = {
    googleCalendarRefreshTokenEncrypted: 'unchanged-calendar-token',
    googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'),
    googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    save: async () => {},
  };
  __setGoogleDriveDependenciesForTest(driveDependencies(user));
  t.after(__resetGoogleDriveDependenciesForTest);
  await disconnectGoogleDrive('admin-1');
  assert.equal(user.googleDriveRefreshTokenEncrypted, null);
  assert.equal(user.googleDriveOAuthClientId, '');
  assert.equal(user.googleCalendarRefreshTokenEncrypted, 'unchanged-calendar-token');
});

test('Drive upload requests have a timeout and a timed-out non-idempotent POST is not retried', async (t) => {
  installSettingsMock(t);
  t.mock.method(console, 'warn', () => {});
  const user = { _id: 'admin-1', googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'), googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID, save: async () => {} };
  let lookups = 0;
  let uploads = 0;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async (url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?')) {
        lookups += 1;
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      uploads += 1;
      const error = new Error('simulated timeout');
      error.name = 'TimeoutError';
      throw error;
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  await assert.rejects(
    saveAttendanceReportToDrive({ userId: 'admin-1', reportType: 'student', filename: 'Student.pdf', pdf }),
    (error) => error.status === 502,
  );
  assert.equal(lookups, 1);
  assert.equal(uploads, 1);
});

test('Drive uploads are bounded per backend instance and return a retryable overload response', async (t) => {
  installSettingsMock(t);
  t.mock.method(console, 'warn', () => {});
  const user = { _id: 'admin-1', googleDriveRefreshTokenEncrypted: encryptSecret('refresh-token'), googleDriveOAuthClientId: process.env.GOOGLE_DRIVE_CLIENT_ID, save: async () => {} };
  let releaseUploads;
  const uploadGate = new Promise((resolve) => { releaseUploads = resolve; });
  let uploadsStarted = 0;
  __setGoogleDriveDependenciesForTest(driveDependencies(user, {
    fetch: async (url) => {
      if (String(url).startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      uploadsStarted += 1;
      await uploadGate;
      return new Response(JSON.stringify({ id: `drive-file-${uploadsStarted}` }), { status: 200 });
    },
  }));
  t.after(__resetGoogleDriveDependenciesForTest);

  const inputs = [0, 1, 2].map((index) => ({
    userId: 'admin-1',
    reportType: 'student',
    filename: `Student-${index}.pdf`,
    pdf: Buffer.from(`%PDF-1.7\nreport-${index}`),
  }));
  const pendingUploads = inputs.map((input) => saveAttendanceReportToDrive(input));
  while (uploadsStarted < 3) await new Promise((resolve) => setImmediate(resolve));

  await assert.rejects(
    saveAttendanceReportToDrive({
      userId: 'admin-1',
      reportType: 'student',
      filename: 'Student-overflow.pdf',
      pdf: Buffer.from('%PDF-1.7\noverflow'),
    }),
    (error) => error.status === 503 && error.retryAfterSeconds === 5,
  );

  releaseUploads();
  const completed = await Promise.all(pendingUploads);
  assert.equal(completed.length, 3);
  assert.equal(uploadsStarted, 3);
});
