import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

const MEMBER = { email: 'sam.member@e2e.test', password: 'member-password-12', name: 'Sam Member' };

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe.serial('foundation', () => {
  test('unauthenticated users are sent to sign-in, and bad credentials are refused', async ({ page }) => {
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login$/);
    await signIn(page, E2E.admin, 'wrong-password-123');
    // Scoped to the form: Next.js adds its own (empty) role=alert route announcer.
    await expect(page.locator('form').getByRole('alert')).toHaveText('Invalid email or password');
  });

  test('Super Admin sees every area and creates a team member', async ({ page }) => {
    await signIn(page, E2E.admin, E2E.password);
    await expect(page).toHaveURL(/\/chat$/);
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const item of ['Chat', 'Projects', 'Creative Studio', 'Admin AI', 'Console']) {
      await expect(nav.getByRole('link', { name: item })).toBeVisible();
    }

    await nav.getByRole('link', { name: 'Console' }).click();
    await expect(page.getByRole('heading', { name: 'Console' })).toBeVisible();
    await page.getByRole('button', { name: 'Add user' }).click();
    const form = page.getByRole('form', { name: 'Add user' });
    await form.getByLabel('Full name').fill(MEMBER.name);
    await form.getByLabel('Email').fill(MEMBER.email);
    await form.getByLabel('Initial password').fill(MEMBER.password);
    await form.getByLabel('Design').check();
    await form.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByRole('status')).toContainText(`${MEMBER.email} was created`);
    const row = page.getByRole('row').filter({ hasText: MEMBER.email });
    await expect(row).toContainText('Design');
    await expect(row.getByLabel(`Role for ${MEMBER.email}`)).toHaveValue('TEAM_MEMBER');

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('Team Member cannot see or reach administration, in the UI or the API', async ({ page }) => {
    await signIn(page, MEMBER.email, MEMBER.password);
    await expect(page).toHaveURL(/\/chat$/);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Chat' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Console' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Admin AI' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Creative Studio' })).toHaveCount(0);

    await page.goto('/admin/ai');
    await expect(page).toHaveURL(/\/chat$/);
    // The backend refuses on its own, whatever the UI shows.
    const res = await page.request.get('/api/users');
    expect(res.status()).toBe(403);
  });

  test('dark mode toggles and persists across reloads', async ({ page }) => {
    await signIn(page, MEMBER.email, MEMBER.password);
    const html = page.locator('html');
    const wasDark = ((await html.getAttribute('class')) ?? '').includes('dark');
    await page.getByRole('button', { name: wasDark ? 'Switch to light mode' : 'Switch to dark mode' }).click();
    await page.reload();
    if (wasDark) await expect(html).not.toHaveClass(/dark/);
    else await expect(html).toHaveClass(/dark/);
  });
});
