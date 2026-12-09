import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

const SECRETS = ['e2e-fake-token', '127.0.0.1:3199'];

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin);
  await page.getByLabel('Password').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

/** Collects every response body the browser receives, to prove the provider token never reaches it. */
function recordBodies(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on('response', (r) => {
    if (r.request().resourceType() !== 'image') bodies.push(r.text().catch(() => ''));
  });
  return async () => (await Promise.all(bodies)).join('\n');
}

test.describe.serial('team chat', () => {
  test('a Super Admin makes a model the chat default', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/models');
    await page.getByRole('button', { name: 'Add model' }).click();
    const form = page.getByRole('form', { name: 'Add model' });
    await form.getByLabel('Hugging Face model id').fill('e2e/fake-chat');
    await form.getByLabel('Display name').fill('Fake chat');
    await form.getByRole('button', { name: 'Add model' }).click();
    const card = page.getByRole('list', { name: 'Models' }).getByRole('listitem').filter({ hasText: 'e2e/fake-chat' });
    await card.getByRole('button', { name: 'Default for chat' }).click();
    await expect(card.getByText('Chat default', { exact: true })).toBeVisible();
  });

  test('answers stream through the web proxy, and Stop keeps what was written', async ({ page }) => {
    const allBodies = recordBodies(page);
    await signIn(page);
    await page.goto('/chat');
    const input = page.getByLabel('Message', { exact: true });
    await input.fill('Say hello');
    await input.press('Enter');
    await expect(page.getByText('Hello from the fake model.')).toBeVisible();
    await expect(page.getByLabel('Guidelines in use')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Say hello' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Conversations' }).getByRole('button', { name: /Say hello/ })).toBeVisible();

    await input.fill('Give me a long answer');
    await input.press('Enter');
    await expect(page.getByText('This is a deliberately slow answer.').first()).toBeVisible(); // arrived before the stream ended
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();

    // History survives a reload.
    await page.reload();
    await page.getByRole('complementary', { name: 'Conversations' }).getByRole('button', { name: /Say hello/ }).click();
    await expect(page.getByText('Hello from the fake model.')).toBeVisible();
    await expect(page.getByText('Stopped', { exact: true })).toBeVisible();

    // The provider token and address never reach the browser: not in responses, not in the JS bundle.
    const scripts = await page.evaluate(() => Array.from(document.scripts, (s) => s.src).filter(Boolean));
    const bundle = (await Promise.all(scripts.map(async (src) => (await page.request.get(src)).text()))).join('\n');
    const seen = (await allBodies()) + bundle;
    for (const s of SECRETS) expect(seen).not.toContain(s);
  });
});
