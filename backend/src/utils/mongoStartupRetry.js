const TRANSIENT_MONGO_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENOTFOUND',
]);

const TRANSIENT_MONGO_ERRORS = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
]);

function isTransientMongoStartupError(error) {
  let current = error;
  let hasServerSelectionError = false;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (TRANSIENT_MONGO_CODES.has(String(current.code || '').toUpperCase())) return true;
    if (TRANSIENT_MONGO_ERRORS.has(current.name)) return true;
    if (current.name === 'MongoServerError') return false;
    if (current.name === 'MongoServerSelectionError'
      || current.name === 'MongooseServerSelectionError') {
      hasServerSelectionError = true;
    }
    current = current.cause;
  }
  return hasServerSelectionError;
}

function errorSummary(error) {
  let current = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (current.code) return `${current.name || 'MongoDB error'}, ${current.code}`;
    current = current.cause;
  }
  return error.name || 'MongoDB connection error';
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function retryMongoStartup(
  initialize,
  {
    sleep = wait,
    onRetry = ({ attempt, delayMs, error }) => {
      console.warn(
        `MongoDB is temporarily unavailable (${errorSummary(error)}). `
        + `Retrying backend startup in ${delayMs / 1_000}s (attempt ${attempt}).`,
      );
    },
  } = {},
) {
  let attempt = 0;
  while (true) {
    try {
      return await initialize();
    } catch (error) {
      if (!isTransientMongoStartupError(error)) throw error;
      attempt += 1;
      const delayMs = Math.min(1_000 * (2 ** Math.min(attempt - 1, 5)), 30_000);
      onRetry({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
}
