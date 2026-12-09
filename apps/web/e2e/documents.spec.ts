import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

const ORIGIN = { Origin: 'http://localhost:3100' };

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin);
  await page.getByLabel('Password').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test('upload a project document, search it, get it cited in project chat, then delete it', async ({ page }) => {
  await signIn(page);
  const project = (await (await page.request.post('/api/projects', { headers: ORIGIN, data: { name: 'Docs E2E', kind: 'INTERNAL' } })).json()) as { id: string };
  const models = (await (await page.request.get('/api/chat/models')).json()) as unknown[];
  if (!models.length) {
    const m = (await (await page.request.post('/api/models', { headers: ORIGIN, data: { modelId: 'e2e/docs-chat', label: 'Docs chat', capabilities: ['CHAT'] } })).json()) as { id: string };
    await page.request.patch(`/api/models/${m.id}`, { headers: ORIGIN, data: { isChatDefault: true } });
  }

  await page.goto(`/projects/${project.id}`);
  await page.waitForLoadState('networkidle'); // a file set before hydration never reaches React's onChange
  await page.getByLabel('Upload document').setInputFiles({ name: 'zephyr-brief.txt', mimeType: 'text/plain', buffer: Buffer.from('Zephyr launch budget is 40k euros.\n\nLaunch date: 12 March.') });
  const list = page.getByRole('list', { name: 'Documents' });
  await expect(list.getByRole('link', { name: 'zephyr-brief.txt' })).toBeVisible();
  await expect(list.getByText('Searchable (keyword)')).toBeVisible();

  await page.getByRole('textbox', { name: 'Search documents' }).fill('zephyr budget');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Search results' }).getByText('Zephyr launch budget is 40k euros.')).toBeVisible();

  const file = await page.request.get((await list.getByRole('link', { name: 'zephyr-brief.txt' }).getAttribute('href'))!);
  expect(file.headers()['content-disposition']).toContain('attachment');
  expect(await file.text()).toContain('40k euros');

  await page.getByRole('link', { name: /Start project chat/ }).click();
  await expect(page).toHaveURL(/\/chat\?project=/);
  const input = page.getByLabel('Message', { exact: true });
  await input.fill('What is the Zephyr budget?');
  await input.press('Enter');
  await expect(page.getByText('The project file covers this [1].')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Sources' }).getByRole('link', { name: 'zephyr-brief.txt' })).toBeVisible();

  await page.goto(`/projects/${project.id}`);
  await list.getByRole('button', { name: 'Delete zephyr-brief.txt' }).click();
  await expect(page.getByText('No documents yet.')).toBeVisible();
});
