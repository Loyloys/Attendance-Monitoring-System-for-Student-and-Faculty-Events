// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import CompleteGoogleProfile from '../src/auth/CompleteGoogleProfile';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({ refreshSession: vi.fn() }),
}));

vi.mock('../src/data/authService', () => ({
  AuthService: {
    completeGoogleProfile: vi.fn(),
    logout: vi.fn(),
  },
}));

import { AuthService } from '../src/data/authService';

const completeGoogleProfile = vi.mocked(AuthService.completeGoogleProfile);

describe('CompleteGoogleProfile', () => {
  afterEach(cleanup);
  beforeEach(() => {
    vi.clearAllMocks();
    completeGoogleProfile.mockResolvedValue({ status: 'signup_pending' });
  });

  it('submits the selected department with the account request', async () => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/login/complete-profile',
        state: { prefill: { name: 'Student Name', email: 'student@example.edu', picture: '' } },
      }]}>
        <CompleteGoogleProfile />
      </MemoryRouter>,
    );

    const department = screen.getByRole('combobox', { name: /department \/ program/i });
    expect(Array.from((department as HTMLSelectElement).options).map(option => option.value)).toEqual([
      '',
      'IT',
      'BSEMC',
      'BSFT',
      'BSAT',
      'BSET',
    ]);

    fireEvent.change(department, { target: { value: 'BSEMC' } });
    fireEvent.click(screen.getByRole('button', { name: /submit account request/i }));

    await waitFor(() => expect(completeGoogleProfile).toHaveBeenCalledWith('BSEMC'));
  });
});
