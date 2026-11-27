import { AppError, ValidationError } from '../utils/errors.js';

export function notFound(request, response) {
  response.status(404).json({ detail: 'Not found.' });
}

export function errorHandler(error, request, response, next) {
  if (response.headersSent) return next(error);

  const retryAfterSeconds = Number(error.retryAfterSeconds);
  if (Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0) {
    response.set('Retry-After', String(retryAfterSeconds));
  }

  let status = error.status || error.statusCode || 500;
  let payload = { detail: status >= 500 ? 'An unexpected server error occurred.' : error.message };

  if (error instanceof ValidationError) {
    payload = { detail: error.message, ...error.details };
  } else if (error.name === 'ValidationError' && error.errors) {
    status = 400;
    payload = Object.fromEntries(Object.entries(error.errors).map(([field, detail]) => [field, detail.message]));
  } else if (error.name === 'CastError') {
    status = 400;
    payload = { detail: 'A supplied identifier or value has an invalid format.' };
  } else if (error.code === 11000) {
    status = 409;
    const field = Object.keys(error.keyPattern || error.keyValue || {})[0] || 'field';
    payload = { detail: 'A record with that unique value already exists.', [field]: 'This value is already in use.' };
  } else if (error.type === 'entity.parse.failed') {
    status = 400;
    payload = { detail: 'Request body contains invalid JSON.' };
  } else if (error instanceof AppError) {
    // Deliberate operational errors (e.g. "email delivery is unconfigured")
    // must reach the caller accurately, even at 503. Only unexpected
    // non-AppError crashes stay masked as a generic server error.
    payload = { detail: error.message, ...error.details };
  }

  if ((status === 429 || status === 503)
    && Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0) {
    payload.retryAfterSeconds = retryAfterSeconds;
  }
  if (error.rateLimitHeaders && typeof error.rateLimitHeaders === 'object') {
    for (const [header, value] of Object.entries(error.rateLimitHeaders)) {
      response.set(header, String(value));
    }
  }

  // Only a string code is echoed. MongoDB's duplicate-key errors carry a numeric
  // `code`, which must never reach the client.
  if (typeof error.code === 'string') payload.code = error.code;

  if (status >= 500 && status !== 503 && process.env.NODE_ENV !== 'test') {
    console.error(JSON.stringify({
      event: 'api_server_error',
      status,
      group: request.trafficGroup || 'api',
      errorType: typeof error.name === 'string' ? error.name : 'Error',
    }));
  }
  return response.status(status).json(payload);
}
