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
    await assert.rejects(
      verifyRecaptchaToken('test-token', {
        fetchProvider: async () => { fetchCalled = true; },
        recordValidation: async () => {},
      }),
      /reCAPTCHA is not configured on the server/,
    );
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
      error => error.status === 400,
    );
  });

  assert.equal(fetchCount, 1);
});
