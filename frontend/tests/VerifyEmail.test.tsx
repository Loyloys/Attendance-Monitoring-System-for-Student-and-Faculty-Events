// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React, { StrictMode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VerifyEmail from '../src/auth/VerifyEmail';

vi.mock('../src/data/eventApi', () => ({
  eventApi: {
    verifyEmailSignup: vi.fn(),
  },
}));

import { eventApi } from '../src/data/eventApi';

const verifyEmailSignup = vi.mocked(eventApi.verifyEmailSignup);

describe('VerifyEmail', () => {
  afterEach(cleanup);
  beforeEach(() => {
    vi.clearAllMocks();
    verifyEmailSignup
      .mockResolvedValueOnce({ status: 'received', message: 'Your signup request is awaiting review.' })
      .mockRejectedValue(new Error('This verification link is invalid, expired, or already used.'));
  });

  it('submits the single-use token only once when StrictMode replays the effect', async () => {
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/verify-email?token=single-use-token']}>
          <VerifyEmail />
        </MemoryRouter>
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText('Your signup request is awaiting review.')).toBeTruthy());
    expect(verifyEmailSignup).toHaveBeenCalledTimes(1);
    expect(verifyEmailSignup).toHaveBeenCalledWith('single-use-token');
  });
});
