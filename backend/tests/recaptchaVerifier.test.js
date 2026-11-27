import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyRecaptchaToken } from '../src/services/authService.js';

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

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://www.google.com/recaptcha/api/siteverify');
  const body = new URLSearchParams(requests[0].options.body);
  assert.equal(body.get('secret'), 'test-single-key-secret');
  assert.equal(body.get('response'), 'test-token');
  assert.equal(validations[0][1].status, 'VALID');
});

test('does not fall back to another secret when RECAPTCHA_SECRET_KEY is missing', async () => {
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
      assert.match(warnings.join('\n'), /backend_secret_missing/);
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
        && /active site key matches RECAPTCHA_SECRET_KEY/i.test(error.details?.detail),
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
      assert.match(warnings.join('\n'), /provider_reports_missing_secret/);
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
      assert.match(warnings.join('\n'), /provider_rejected_secret/);
      assert.doesNotMatch(warnings.join('\n'), new RegExp(`${secret}|${token}`));
    });
  });

  assert.equal(validations[0][1].status, 'INVALID');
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
        error => error.status === 400 && /could not verify the reCAPTCHA response/i.test(error.details?.detail),
      );
      assert.match(warnings.join('\n'), /token_rejected/);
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
      assert.match(warnings.join('\n'), /token_expired_or_reused/);
    });
  });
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
