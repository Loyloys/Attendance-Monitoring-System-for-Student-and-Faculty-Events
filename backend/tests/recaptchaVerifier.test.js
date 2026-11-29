import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyRecaptchaToken } from '../src/services/authService.js';
import { SystemSetting } from '../src/models/index.js';
import { RECAPTCHA_SECRET_KEY_SETTING } from '../src/services/systemSettingsService.js';
import { encryptSecret } from '../src/utils/secretBox.js';

SystemSetting.findById = () => ({ lean: async () => null });

async function withEnvironment(values, callback) {
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await callback();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function captureWarnings(callback) {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...values) => warnings.push(values.map(String).join(' '));
  try {
    return await callback(warnings);
  } finally {
    console.warn = originalWarn;
  }
}

test('verifies a token with only RECAPTCHA_SECRET_KEY', async () => {
  const requests = [];
  const validations = [];

  await withEnvironment({
    RECAPTCHA_SECRET_KEY: 'test-single-key-secret',
    CUSTOM_RECAPTCHA_SECRET_KEY: 'unused-custom-secret',
  }, async () => {
    await verifyRecaptchaToken('test-token', {
      fetchProvider: async (url, options) => {
        requests.push({ url, options });
        return { ok: true, json: async () => ({ success: true }) };
      },
      recordValidation: async (...args) => validations.push(args),
    });
  });

  test('verifies with the encrypted Admin secret before the environment fallback', async () => {
    const adminSecret = 'admin-priority-secret';
    const requests = [];
    await withEnvironment({
      RECAPTCHA_SECRET_KEY: 'environment-fallback-secret',
      EVENT_QR_ENCRYPTION_KEY: 'test-only-encryption-key-with-at-least-32-characters',
    }, async () => {
      const encryptedSecret = encryptSecret(adminSecret);
      SystemSetting.findById = id => ({
        lean: async () => id === RECAPTCHA_SECRET_KEY_SETTING ? { value: encryptedSecret } : null,
      });
      try {
        await verifyRecaptchaToken('test-token', {
          fetchProvider: async (_url, options) => {
            requests.push(new URLSearchParams(options.body).get('secret'));
            return { ok: true, json: async () => ({ success: true }) };
          },
          recordValidation: async () => {},
        });
      } finally {
        SystemSetting.findById = () => ({ lean: async () => null });
      }
    });
    assert.deepEqual(requests, [adminSecret]);
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://www.google.com/recaptcha/api/siteverify');
  const body = new URLSearchParams(requests[0].options.body);
  assert.equal(body.get('secret'), 'test-single-key-secret');
  assert.equal(body.get('response'), 'test-token');
  assert.equal(validations[0][1].status, 'VALID');
});

test('fails closed when the matching backend secret is missing', async () => {
  let fetchCalled = false;

  await withEnvironment({
    RECAPTCHA_SECRET_KEY: undefined,
    CUSTOM_RECAPTCHA_SECRET_KEY: 'unused-custom-secret',
  }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => { fetchCalled = true; },
          recordValidation: async () => {},
        }),
        /reCAPTCHA is not configured on the server/,
      );
      assert.match(warnings.join('\n'), /secret_missing/);
      assert.doesNotMatch(warnings.join('\n'), /unused-custom-secret|test-token/);
    });
  });

  assert.equal(fetchCalled, false);
});

test('rejects a token when single-secret verification fails', async () => {
  let fetchCount = 0;

  await withEnvironment({ RECAPTCHA_SECRET_KEY: 'test-single-key-secret' }, async () => {
    await assert.rejects(
      verifyRecaptchaToken('rejected-token', {
        fetchProvider: async () => {
          fetchCount += 1;
          return { ok: true, json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }) };
        },
        recordValidation: async () => {},
      }),
      error => error.status === 400
        && /Google rejected this reCAPTCHA response/i.test(error.details?.detail)
        && /complete a fresh checkbox/i.test(error.details?.detail)
        && !/RECAPTCHA_SECRET_KEY|site key|configuration/i.test(error.details?.detail),
    );
  });

  assert.equal(fetchCount, 1);
});

test('reports when Google says the backend secret is missing', async () => {
  const validations = [];

  await withEnvironment({ RECAPTCHA_SECRET_KEY: 'test-secret' }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['missing-input-secret'] }),
          }),
          recordValidation: async (...args) => validations.push(args),
        }),
        error => error.status === 503 && /not configured correctly/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_reports_missing_secret \(missing-input-secret\)/);
      assert.doesNotMatch(warnings.join('\n'), /test-secret|test-token/);
    });
  });

  assert.equal(validations[0][1].status, 'NOT_CONFIGURED');
});

test('reports provider secret rejection without logging the secret or token', async () => {
  const secret = 'test-secret-value-not-logged';
  const token = 'test-token-value-not-logged';
  const validations = [];

  await withEnvironment({ RECAPTCHA_SECRET_KEY: secret }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }),
          }),
          recordValidation: async (...args) => validations.push(args),
        }),
        error => error.status === 503 && /configuration is invalid/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_rejected_secret \(invalid-input-secret\)/);
      assert.doesNotMatch(warnings.join('\n'), new RegExp(`${secret}|${token}`));
    });
  });

  assert.equal(validations[0][1].status, 'INVALID');
});

test('classifies invalid-keys as a provider rejection of the reCAPTCHA key setup', async () => {
  const secret = 'test-secret-not-logged';
  const token = 'test-token-not-logged';
  const validations = [];

  await withEnvironment({ RECAPTCHA_SECRET_KEY: secret }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['invalid-keys'] }),
          }),
          recordValidation: async (...args) => validations.push(args),
        }),
        error => error.status === 503
          && /configured reCAPTCHA keys \(invalid-keys\)/i.test(error.message)
          && /matching backend secret/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_rejected_keys \(invalid-keys\)/);
      assert.doesNotMatch(warnings.join('\n'), new RegExp(`${secret}|${token}`));
    });
  });

  assert.equal(validations[0][1].status, 'INVALID');
  assert.match(validations[0][1].troubleshooting, /v2 Checkbox key/);
  assert.doesNotMatch(JSON.stringify(validations), new RegExp(`${secret}|${token}`));
});

test('reports rejected and expired checkbox tokens distinctly', async () => {
  const secret = 'test-secret';
  const token = 'test-token';

  await withEnvironment({ RECAPTCHA_SECRET_KEY: secret }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
          }),
          recordValidation: async () => {},
        }),
        error => error.status === 400
          && /Google rejected this reCAPTCHA response/i.test(error.details?.detail)
          && /complete a fresh checkbox/i.test(error.details?.detail)
          && !/RECAPTCHA_SECRET_KEY|site key|configuration/i.test(error.details?.detail),
      );
      assert.match(warnings.join('\n'), /token_rejected \(invalid-input-response\)/);
    });

    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
          }),
          recordValidation: async () => {},
        }),
        error => error.status === 400 && /expired or was already used/i.test(error.details?.detail),
      );
      assert.match(warnings.join('\n'), /token_expired_or_reused \(timeout-or-duplicate\)/);
    });
  });
});

test('reports unclassified provider rejection without logging provider details', async () => {
  const secret = 'test-secret-not-logged';
  const token = 'test-token-not-logged';
  const providerDetail = 'unknown provider\ncode';
  const sanitizedProviderCode = 'unknown_provider_code';

  await withEnvironment({ RECAPTCHA_SECRET_KEY: secret }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': [providerDetail] }),
          }),
          recordValidation: async () => {},
        }),
        error => error.status === 400
          && error.details?.detail.includes(sanitizedProviderCode)
          && /complete a fresh checkbox/i.test(error.details?.detail)
          && /provide this code/i.test(error.details?.detail)
          && !/RECAPTCHA_SECRET_KEY|site key|configuration/i.test(error.details?.detail),
      );
      assert.match(
        warnings.join('\n'),
        new RegExp(`provider_rejected_token \\(unclassified_provider_error_code: ${sanitizedProviderCode}\\)`),
      );
      assert.doesNotMatch(warnings.join('\n'), new RegExp(`${secret}|${token}|${providerDetail}`));
    });
  });
});

test('reports a missing response code and asks for a fresh checkbox', async () => {
  await withEnvironment({ RECAPTCHA_SECRET_KEY: 'test-secret' }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['missing-input-response'] }),
          }),
          recordValidation: async () => {},
        }),
        error => error.status === 400 && /did not receive the reCAPTCHA response/i.test(error.details?.detail),
      );
      assert.match(warnings.join('\n'), /token_missing_at_provider \(missing-input-response\)/);
    });
  });
});

test('reports malformed provider requests without implying a key mismatch', async () => {
  const validations = [];

  await withEnvironment({ RECAPTCHA_SECRET_KEY: 'test-secret' }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => ({
            ok: true,
            json: async () => ({ success: false, 'error-codes': ['bad-request'] }),
          }),
          recordValidation: async (...args) => validations.push(args),
        }),
        error => error.status === 503
          && /reCAPTCHA verification request as malformed/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_rejected_request \(bad-request\)/);
    });
  });

  assert.equal(validations[0][1].message, 'Google rejected the reCAPTCHA verification request as malformed.');
  assert.equal(validations[0][1].troubleshooting, 'Check the backend reCAPTCHA verification request format.');
});

test('reports network failures without logging provider error details', async () => {
  const secret = 'test-secret-value-not-logged';
  const token = 'test-token-value-not-logged';

  await withEnvironment({ RECAPTCHA_SECRET_KEY: secret }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken(token, {
          fetchProvider: async () => { throw new Error(`request included ${secret} and ${token}`); },
          recordValidation: async () => {},
        }),
        error => error.status === 503 && /temporarily unavailable/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_network_error/);
      assert.doesNotMatch(warnings.join('\n'), new RegExp(`${secret}|${token}`));
    });
  });
});

test('distinguishes rejected HTTP requests from temporary Google outages', async () => {
  await withEnvironment({ RECAPTCHA_SECRET_KEY: 'test-secret' }, async () => {
    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => ({ ok: false, status: 400 }),
          recordValidation: async () => {},
        }),
        error => error.status === 503 && /Google rejected the reCAPTCHA verification request/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_http_rejected_request \(status 400\)/);
    });

    await captureWarnings(async warnings => {
      await assert.rejects(
        verifyRecaptchaToken('test-token', {
          fetchProvider: async () => ({ ok: false, status: 503 }),
          recordValidation: async () => {},
        }),
        error => error.status === 503 && /temporarily unavailable/i.test(error.message),
      );
      assert.match(warnings.join('\n'), /provider_http_unavailable \(status 503\)/);
    });
  });
});
