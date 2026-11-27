import { useCallback, useEffect, useState } from 'react';

type RateLimitedError = Error & {
  name: 'RateLimitError';
  status: number;
  retryAfterSeconds: number;
};

function isRateLimitedError(error: unknown): error is RateLimitedError {
  return error instanceof Error
    && error.name === 'RateLimitError'
    && 'status' in error
    && typeof error.status === 'number'
    && 'retryAfterSeconds' in error
    && typeof error.retryAfterSeconds === 'number'
    && Number.isSafeInteger(error.retryAfterSeconds)
    && error.retryAfterSeconds > 0;
}

export function useRateLimitCountdown() {
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [status, setStatus] = useState(429);

  useEffect(() => {
    if (secondsRemaining <= 0) return undefined;
    const timer = window.setTimeout(
      () => setSecondsRemaining(current => Math.max(0, current - 1)),
      1_000,
    );
    return () => window.clearTimeout(timer);
  }, [secondsRemaining]);

  const startCountdown = useCallback((error: unknown) => {
    if (!isRateLimitedError(error)) return false;
    setStatus(error.status);
    setSecondsRemaining(error.retryAfterSeconds);
    return true;
  }, []);

  const duration = `${secondsRemaining} second${secondsRemaining === 1 ? '' : 's'}`;
  const message = secondsRemaining > 0
    ? status === 429
      ? `Too many requests. Try again in ${duration}.`
      : `Service temporarily unavailable. Try again in ${duration}.`
    : '';

  return {
    secondsRemaining,
    message,
    startCountdown,
    isCoolingDown: secondsRemaining > 0,
  };
}
