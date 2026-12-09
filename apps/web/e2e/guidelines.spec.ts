import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin);
  await page.getByLabel('Password').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function createGuideline(page: Page, scope: string, title: string, project?: string) {
  await page.goto('/guidelines');
  await page.getByRole('button', { name: 'New guideline' }).click();
  const form = page.getByRole('form', { name: 'New guideline' });
  await form.getByLabel('Applies to').selectOption({ label: scope });
  if (project) await form.getByLabel('Project').selectOption({ label: project });
  await form.getByLabel('Title').fill(title);
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

async function writeRule(page: Page, statement: string, strength: 'MUST' | 'SHOULD', value: string) {
  await page.getByLabel('Rule 1 section').fill('Brand');
  await page.getByLabel('Rule 1 strength').selectOption({ label: strength });
  await page.getByLabel('Rule 1 statement').fill(statement);
  await page.getByLabel('Rule 1 topic').fill('brand.color.primary');
  await page.getByLabel('Rule 1 value').fill(value);
}

test('a strict conflict blocks publishing; the AI context follows precedence', async ({ page }) => {
  await signIn(page);
  const created = await page.request.post('/api/projects', { headers: { Origin: 'http://localhost:3100' }, data: { name: 'Guide Project', kind: 'INTERNAL' } });
  const projectId = (await created.json()).id as string;

  await createGuideline(page, 'The whole company', 'Brand basics');
  await page.getByRole('button', { name: 'Write the first version' }).click();
  await writeRule(page, 'Primary colour is blue', 'MUST', 'blue');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/^v1 published \d/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Rules' })).toContainText('Primary colour is blue');

  await createGuideline(page, 'A project', 'Guide Project rules', 'Guide Project');
  await page.getByRole('button', { name: 'Write the first version' }).click();
  await writeRule(page, 'Primary colour is red', 'MUST', 'red');
  await page.getByRole('button', { name: 'Publish' }).click();
  const report = page.getByRole('region', { name: 'Conflict report' });
  await expect(report).toContainText('1 conflict(s) block publishing.');
  await expect(report).toContainText('Brand basics');
  await expect(page.getByText('Not published yet')).toBeVisible();

  await page.getByLabel('Rule 1 strength').selectOption({ label: 'SHOULD' });
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/^v1 published \d/)).toBeVisible();

  await page.goto(`/projects/${projectId}`);
  await page.getByRole('button', { name: 'Preview AI context' }).click();
  const ctx = page.locator('pre');
  await expect(ctx).toContainText('# Platform rules');
  await expect(ctx).toContainText('MUST: Primary colour is blue');
  await expect(ctx).not.toContainText('red'); // the project preference is dropped under the company MUST
});
