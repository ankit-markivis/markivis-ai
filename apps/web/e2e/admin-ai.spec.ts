import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin);
  await page.getByLabel('Password').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test.describe.serial('admin ai', () => {
  test('set up a model in the registry', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/ai');
    await expect(page.getByText('No Admin AI model is set up.')).toBeVisible();
    await page.getByRole('link', { name: 'Add one under Models' }).click();

    await page.getByRole('button', { name: 'Add model' }).click();
    const form = page.getByRole('form', { name: 'Add model' });
    await form.getByLabel('Hugging Face model id').fill('e2e/fake-model');
    await form.getByLabel('Display name').fill('Fake model');
    await form.getByLabel('Tool calling').check();
    await form.getByRole('button', { name: 'Add model' }).click();

    const card = page.getByRole('list', { name: 'Models' }).getByRole('listitem').filter({ hasText: 'e2e/fake-model' });
    await card.getByRole('button', { name: 'Use for Admin AI' }).click();
    await expect(card.getByText('Admin AI', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Test' }).click();
    await expect(page.getByText('Model replied: “OK”')).toBeVisible();
  });

  test('a proposed change is saved only after Confirm', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/ai');
    const input = page.getByLabel('Message', { exact: true });
    await input.fill('Create an internal project called "AI Launch"');
    await input.press('Enter');

    const card = page.getByRole('region', { name: /Proposed action: Create internal project "AI Launch"/ });
    await expect(card.getByText('Waiting for your confirmation')).toBeVisible();
    await expect(page.getByText('I prepared the change. Please review and confirm it.')).toBeVisible();
    const before = (await (await page.request.get('/api/projects')).json()) as { name: string }[];
    expect(before.map((p) => p.name)).not.toContain('AI Launch');

    await card.getByRole('button', { name: 'Confirm' }).click();
    await expect(card.getByText('Done')).toBeVisible();
    const after = (await (await page.request.get('/api/projects')).json()) as { name: string }[];
    expect(after.map((p) => p.name)).toContain('AI Launch');
    await expect(page.getByRole('complementary', { name: 'Conversations' }).getByRole('button', { name: /Create an internal project/ })).toBeVisible();
  });
});
