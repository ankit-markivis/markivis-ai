import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../playwright.config';

const PAT = { email: 'pat.designer@e2e.test', password: 'pat-password-123', name: 'Pat Designer' };
const ORIGIN = { Origin: 'http://localhost:3100' };

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test.describe.serial('projects', () => {
  let hiddenProjectId: string;

  test('Super Admin creates a client project and adds a member', async ({ page }) => {
    await signIn(page, E2E.admin, E2E.password);
    const created = await page.request.post('/api/users', {
      headers: ORIGIN,
      data: { email: PAT.email, name: PAT.name, password: PAT.password, roles: ['TEAM_MEMBER'], departmentIds: [] },
    });
    expect(created.status()).toBe(201);
    const hidden = await page.request.post('/api/projects', { headers: ORIGIN, data: { name: 'Internal Ops', kind: 'INTERNAL' } });
    hiddenProjectId = (await hidden.json()).id;

    await page.goto('/projects');
    await page.getByRole('button', { name: 'New project' }).click();
    const form = page.getByRole('form', { name: 'New project' });
    await form.getByLabel('Project name').fill('ABC Website');
    await form.getByLabel('Client name').fill('ABC Ltd');
    await form.getByLabel('Design').check();
    await form.getByLabel('Description').fill('B2B SaaS marketing site.');
    await form.getByRole('button', { name: 'Create project' }).click();

    await expect(page.getByRole('heading', { name: 'ABC Website' })).toBeVisible();
    await expect(page.getByText('ABC Ltd')).toBeVisible();
    const add = page.getByRole('form', { name: 'Add member' });
    await add.getByLabel('Person to add').selectOption({ label: `${PAT.name} (${PAT.email})` });
    await add.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByRole('list', { name: 'Members' })).toContainText(PAT.email);
  });

  test('a member sees only their projects, read-only, and other projects are not found', async ({ page }) => {
    await signIn(page, PAT.email, PAT.password);
    await page.goto('/projects');
    const list = page.getByRole('list', { name: 'Projects' });
    await expect(list.getByRole('link')).toHaveCount(1);
    await list.getByRole('link', { name: /ABC Website/ }).click();
    await expect(page.getByRole('heading', { name: 'ABC Website' })).toBeVisible();
    await expect(page.getByText('You: Member')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Add member' })).toHaveCount(0);

    await page.goto(`/projects/${hiddenProjectId}`);
    await expect(page.getByRole('heading', { name: 'Project not found' })).toBeVisible();
    expect((await page.request.get(`/api/projects/${hiddenProjectId}`)).status()).toBe(404);
  });
});
