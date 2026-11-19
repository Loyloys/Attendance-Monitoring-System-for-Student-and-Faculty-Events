import { expect, test } from '@playwright/test';
import { ACCOUNTS, signIn } from './helpers';

test.describe('Admin account actions and signup ID prefill', () => {
  test('user management shows the archive action without blocking or deactivation controls', async ({ page }) => {
    await signIn(page, ACCOUNTS.admin, 'admin');
    await page.goto('/admin/users');

    await expect(page.getByRole('button', { name: 'Add account' })).toHaveCount(0);

    const row = page.getByTestId('user-account-row').filter({ hasText: ACCOUNTS.student }).first();
    const archive = row.getByRole('button', { name: 'Archive account' });
    await expect(archive).toBeVisible();
    await expect(archive.locator('svg.lucide-archive')).toHaveCount(1);
    await expect(row.getByRole('button', { name: /block account|restore access|deactivate account|reactivate account/i })).toHaveCount(0);
  });

  test('user management shows every account without horizontal overflow across viewport sizes', async ({ page }) => {
    const users = Array.from({ length: 27 }, (_, index) => ({
      id: `STU-${String(index + 1).padStart(3, '0')}`,
      revision: 0,
      profileRevision: 0,
      username: `student${index + 1}`,
      name: index === 0 ? 'Alexandria A Very Long Student Name That Should Wrap Naturally' : `Student ${index + 1}`,
      email: index === 0
        ? `${'long.email.address.'.repeat(8)}student@student.buksu.edu.ph`
        : `student${index + 1}@gmail.com`,
      contact: '09120000000',
      role: index % 2 === 0 ? 'Student' : 'Faculty',
      department: 'College of Information Technology',
      status: 'Active',
      approvalStatus: 'approved',
      hasApplicationPassword: true,
      createdAt: '2026-01-15T00:00:00.000Z',
      eventRegistrationCount: 0,
      attendanceCount: 0,
    }));
    await page.route('**/api/admin/state/**', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1, users, events: [], attendance: [], forms: [], responses: [],
        feedback: [], revokedIdentifiers: [],
      }),
    }));
    await signIn(page, ACCOUNTS.admin, 'admin');
    await page.goto('/admin/users');

    const list = page.getByTestId('user-account-list');
    await expect(page.getByTestId('user-results-count')).toHaveText('Showing 27 of 27 accounts');
    await expect(list.getByTestId('user-account-row')).toHaveCount(27);
    await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0);
    await expect(list).toContainText('Alexandria A Very Long Student Name That Should Wrap Naturally');
    await expect(list).toContainText(users[0].email);

    for (const width of [390, 768, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(list.getByTestId('user-account-row').first()).toBeVisible();
      expect(await list.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    }
    await expect(list.getByRole('columnheader', { name: 'Account' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const firstAccount = list.getByTestId('user-account-row').first();
    const archiveAction = firstAccount.getByRole('button', { name: 'Archive account' });
    await expect(archiveAction).toBeVisible();
    expect(await archiveAction.evaluate(button => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await page.getByRole('textbox', { name: 'Search users' }).fill('no matching account');
    await expect(list).toContainText('No accounts match the current filters.');
  });

  test('signup requests fit phone, tablet, and desktop widths with long details', async ({ page }) => {
    const requests = Array.from({ length: 12 }, (_, index) => ({
      id: `REQ-RESPONSIVE-${index}`,
      revision: 0,
      provider: 'email',
      emailVerified: true,
      googleEmail: index === 0 ? `${'long.email.address.'.repeat(8)}student@student.buksu.edu.ph` : `applicant${index}@gmail.com`,
      accountId: `2401105${String(index).padStart(4, '0')}`,
      name: index === 0 ? 'Alexandria A Very Long Applicant Name That Should Wrap Naturally' : `Applicant ${index}`,
      department: '',
      phone: '',
      pendingRole: 'student',
      status: 'pending',
      createdAt: '2026-01-15T08:30:00.000Z',
    }));
    await signIn(page, ACCOUNTS.admin, 'admin');
    await page.route('**/api/admin/signup-requests/**', route => {
      const requestStatus = new URL(route.request().url()).searchParams.get('status');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(requestStatus === 'pending' ? requests : []),
      });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/signup-requests');

    const list = page.getByTestId('signup-request-list');
    await expect(list.getByTestId('signup-request-row')).toHaveCount(12);
    await expect(list.getByTestId('signup-account-id').first()).toBeVisible();
    await expect(list).toContainText(requests[0].name);
    await expect(list).toContainText(requests[0].googleEmail);

    for (const width of [390, 768, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(list.getByTestId('signup-request-row').first()).toBeVisible();
      expect(await list.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    }
    await expect(list.getByRole('columnheader', { name: 'Applicant' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const firstRequest = list.getByTestId('signup-request-row').first();
    for (const actionName of ['Approve', 'Reject']) {
      const action = firstRequest.getByRole('button', { name: actionName });
      await expect(action).toBeVisible();
      expect(await action.evaluate(button => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('button', { name: 'approved' }).click();
    await expect(page.getByTestId('signup-requests-panel')).toContainText('No approved signup requests.');
  });

  test('signup review prefills a verified ID suggestion and keeps it editable', async ({ page }) => {
    await signIn(page, ACCOUNTS.admin, 'admin');
    await page.route('**/api/admin/signup-requests/**', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: 'REQ-UI-PREFILL',
        provider: 'email',
        emailVerified: true,
        googleEmail: '2401105160@student.buksu.edu.ph',
        accountId: '2401105160',
        name: 'Verified Applicant',
        department: '',
        phone: '',
        pendingRole: 'student',
        status: 'pending',
        createdAt: null,
        reviewedAt: null,
      }]),
    }));
    await page.goto('/admin/signup-requests');

    const accountId = page.getByTestId('signup-account-id');
    await expect(accountId).toHaveValue('2401105160');
    await expect(accountId).toBeEditable();
    await accountId.fill('2401105161');
    await expect(accountId).toHaveValue('2401105161');
  });
});
