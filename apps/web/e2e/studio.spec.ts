import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

// Runs after projects.spec.ts (files run in name order, one worker), so a project already exists.
// Screenshots go to test-results/ for a human look at layout; assertions carry the pass/fail.

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin);
  await page.getByLabel('Password').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

const modelCard = (page: Page) => page.getByRole('list', { name: 'Models' }).getByRole('listitem').filter({ hasText: 'e2e/fake-image' });

test.describe.serial('creative studio and admin insights', () => {
  test('a Super Admin adds an image model with a price', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/models');
    await page.getByRole('button', { name: 'Add model' }).click();
    const form = page.getByRole('form', { name: 'Add model' });
    await form.getByLabel('Hugging Face model id').fill('e2e/fake-image');
    await form.getByLabel('Display name').fill('Fake image');
    await form.getByLabel('Chat').uncheck();
    await form.getByLabel('Image generation').check();
    await form.getByRole('button', { name: 'Add model' }).click();

    const card = modelCard(page);
    await card.getByText('Pricing, routing and access').click();
    const price = card.getByRole('form', { name: 'New price for Fake image' });
    await price.getByLabel('Per image').fill('0.04');
    await price.getByRole('button', { name: 'Add price' }).click();
    await expect(card.getByText('current')).toBeVisible();
    await expect(card.getByRole('cell', { name: '0.04 USD' })).toBeVisible();
  });

  test('generate an image, open it, make an edit', async ({ page }) => {
    await signIn(page);
    await page.goto('/studio');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A blue product banner for the spring launch');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();

    const job = page.getByRole('list', { name: 'Recent requests' }).getByRole('listitem').first();
    await expect(job.getByRole('button', { name: 'Open' })).toBeVisible({ timeout: 20_000 });
    const library = page.getByRole('list', { name: 'Images' });
    await expect(library.getByRole('listitem')).toHaveCount(1);
    await job.getByRole('button', { name: 'Open' }).click();

    const panel = page.getByRole('dialog');
    await expect(panel.getByText('A blue product banner for the spring launch').first()).toBeVisible();
    await expect(panel.getByText('Fake image (Hugging Face, e2e/fake-image)')).toBeVisible();
    // The image really loads through the API (natural size > 0).
    await expect.poll(() => panel.getByRole('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: 'test-results/studio-asset.png', fullPage: true });

    await panel.getByLabel('Change').fill('Make the background darker');
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(panel.getByText(/Edit started/)).toBeVisible();
    await panel.getByRole('button', { name: 'Close' }).first().click();
    await expect(library.getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
    await expect(library.getByText(/v2/)).toBeVisible();
  });

  test('a daily image limit stops further images with a clear message', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/limits');
    const form = page.getByRole('form', { name: 'Add limit' });
    await form.getByLabel('Measure').selectOption('IMAGES');
    await form.getByLabel('At most').fill('2');
    await form.getByLabel('Period').selectOption('DAY');
    await form.getByRole('button', { name: 'Add limit' }).click();
    const row = page.getByRole('row').filter({ hasText: 'Whole organization' });
    await expect(row.getByRole('cell', { name: '2', exact: true })).toBeVisible(); // two images already made today

    await page.goto('/studio');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('One more image please');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(page.getByText(/daily image limit is reached\. It resets/)).toBeVisible();

    await page.goto('/admin/limits');
    await page.getByRole('button', { name: /Delete limit for/ }).click();
    await expect(page.getByText('No limits. AI use is unlimited.')).toBeVisible();
  });

  test('usage dashboard shows the images and their estimated cost', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/usage');
    const tiles = page.locator('dl').filter({ hasText: 'Estimated cost' });
    await expect(tiles.getByText('Images').locator('..').getByText('2', { exact: true })).toBeVisible();
    await expect(tiles.getByText('0.08 USD')).toBeVisible();
    await expect(page.getByRole('region', { name: 'System health' }).getByText('Database')).toBeVisible();

    await page.getByLabel('Measure').selectOption('images');
    const bars = page.getByRole('list', { name: 'Images per period' }).getByRole('listitem');
    await expect(bars).toHaveCount(30);
    await bars.last().hover();
    await expect(page.getByRole('tooltip')).toContainText('2');
    await page.screenshot({ path: 'test-results/usage-light.png', fullPage: true });

    await page.getByLabel('Breakdown by').selectOption('model');
    await expect(page.getByRole('cell', { name: 'Fake image' })).toBeVisible();

    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await bars.last().hover();
    await page.screenshot({ path: 'test-results/usage-dark.png', fullPage: true });
    await page.getByRole('button', { name: 'Switch to light mode' }).click();

    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(page.getByRole('figure').getByRole('row')).toHaveCount(31);
  });

  test('audit log records the price, the limit and the images', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/audit');
    await expect(page.getByRole('cell', { name: 'model_price.created' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'usage_limit.deleted' })).toBeVisible();
    await page.getByLabel('Action starts with').fill('creative.');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page.getByRole('cell', { name: 'usage_limit.created' })).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'creative.asset_created' }).first()).toBeVisible();
  });
});
