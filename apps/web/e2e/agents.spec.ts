import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

const QUINN = { email: 'quinn.writer@e2e.test', password: 'quinn-password-123', name: 'Quinn Writer' };

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test.describe.serial('agents', () => {
  test('build an agent and share it with a teammate', async ({ page }) => {
    await signIn(page, E2E.admin, E2E.password);
    const created = await page.request.post('/api/users', {
      headers: { Origin: 'http://localhost:3100' },
      data: { email: QUINN.email, name: QUINN.name, password: QUINN.password, roles: ['TEAM_MEMBER'], departmentIds: [] },
    });
    expect(created.status()).toBe(201);

    await page.goto('/agents');
    await page.getByRole('link', { name: 'New agent' }).click();
    const form = page.getByRole('form', { name: 'Agent' });
    await form.getByLabel('Name').fill('Brief writer');
    await form.getByLabel('Instructions').fill('Write creative briefs. Ask for audience and goal first.');
    await expect(form.getByLabel(/Project guidelines/)).toBeDisabled(); // needs a linked project
    await form.getByLabel(/Image generation/).check();
    await form.getByRole('button', { name: 'Create agent' }).click();

    await expect(page.getByRole('heading', { name: 'Brief writer' })).toBeVisible();
    const share = page.getByRole('form', { name: 'Share agent' });
    await share.getByLabel('Person').selectOption({ label: `${QUINN.name} (${QUINN.email})` });
    await share.getByRole('button', { name: 'Share' }).click();
    await expect(page.getByRole('list', { name: 'Shared with' })).toContainText(QUINN.name);

    await form.getByLabel('Name').fill('Brief writer pro');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('list', { name: 'Versions' }).getByRole('listitem')).toHaveCount(2);
  });

  test('the teammate sees it read-only under "Shared with me"', async ({ page }) => {
    await signIn(page, QUINN.email, QUINN.password);
    await page.goto('/agents');
    const shared = page.getByRole('region', { name: 'Shared with me' });
    await shared.getByRole('link', { name: /Brief writer pro/ }).click();
    await expect(page.getByRole('heading', { name: 'Brief writer pro' })).toBeVisible();
    await expect(page.getByText('Can use')).toBeVisible();
    await expect(page.getByText('Write creative briefs.')).toBeVisible();
    await expect(page.getByRole('form', { name: 'Agent' })).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Share agent' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete agent' })).toHaveCount(0);
  });
});
