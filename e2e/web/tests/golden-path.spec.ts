// Golden path through the real app: connect a model, create an agent, chat with it, give
// an agent documents and get a cited answer, find the runs in Activity.
//
// The server is the real backend serving the built web app (see ../serve.py). The only
// stand-in is the model: a scripted TEST DOUBLE that answers deterministically, so these
// tests prove the product's plumbing — not answer quality.

import { expect, test, type Page } from '@playwright/test';

const MODEL_URL = process.env.E2E_MODEL_URL ?? 'http://127.0.0.1:9911/v1';
const MODEL_ID = 'scripted-test-model';
// Names are unique per run, so a reused server (E2E_NO_SERVER) never sees duplicates.
const RUN = Date.now().toString(36);
// Runs can wait in the queue while other tests' runs finish; allow for that.
const ANSWER = { timeout: 45_000 };
const tag = (info: { project: { name: string }; repeatEachIndex: number }) =>
  `${info.project.name}-${info.repeatEachIndex} ${RUN}`;

async function addTestModel(page: Page, name: string) {
  await page.goto('/settings/models');
  await page.getByRole('button', { name: 'Add connection' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByText('This is a model server on this computer').click();
  await dialog.getByLabel('Endpoint URL').fill(MODEL_URL);
  await dialog.getByLabel('Default model').fill(MODEL_ID);
  await dialog.getByRole('button', { name: 'Test' }).click();
  await expect(dialog.getByText('Tested', { exact: false })).toBeVisible(ANSWER);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(`${name} · Local`)).toBeVisible();
}

async function chooseModel(page: Page, connection: string) {
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  const model = page.locator('#mp-model');
  await expect(model).toBeVisible();
  if ((await model.evaluate((el) => el.tagName)) === 'SELECT') await model.selectOption(MODEL_ID);
  else await model.fill(MODEL_ID);
}

test.describe.configure({ mode: 'serial' });

test('describe → review → create → chat', async ({ page }, info) => {
  const connection = `Test double ${tag(info)}`;
  await addTestModel(page, connection);

  await page.goto('/create');
  await expect(page.getByRole('heading', { name: 'What would you like to automate?' })).toBeVisible();
  await page.locator('#prompt').fill('Answer questions about our product and keep replies short.');
  await chooseModel(page, connection);
  await page.getByRole('button', { name: /Draft my agent/ }).click();

  // Review: the plan came from the chosen model and nothing is saved yet.
  const create = page.getByRole('button', { name: 'Create agent' });
  await expect(create).toBeVisible(ANSWER);
  await page.getByLabel('Name').fill(`Product helper ${tag(info)}`);
  await create.click();
  await expect(page).toHaveURL(/\/agents\/[^/]+(\/chat)?$/);

  // Chat with the real runtime (the test double answers).
  await page.getByLabel('Message').fill('What do you do? [[notools]]');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.ag-answer').last()).toContainText('Scripted answer to: What do you do?', ANSWER);
  await expect(page.getByRole('link', { name: 'Details' }).last()).toBeVisible();
});

test('template → upload a document → cited answer → activity', async ({ page }, info) => {
  const connection = `Docs model ${tag(info)}`;
  await addTestModel(page, connection);

  await page.goto('/templates');
  await page.getByRole('button', { name: /Use this template/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Handbook ${tag(info)}`);
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(page).toHaveURL(/\/agents\/[^/]+(\/chat)?$/);

  // Upload a document in the Knowledge tab.
  await page.getByRole('link', { name: 'Knowledge' }).click();
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'handbook.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Leave policy\n\nEmployees get 25 days of paid leave per year.\n'),
  });
  await expect(page.getByText('handbook.md', { exact: true })).toBeVisible();
  await expect(page.getByText('ready', { exact: true })).toBeVisible(ANSWER);

  // Ask: the agent searches the document and cites it.
  await page.getByRole('link', { name: 'Chat' }).click();
  await page.getByLabel('Message').fill('How many days of paid leave do employees get?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.ag-answer').last()).toContainText('25 days', ANSWER);
  await expect(page.getByText('handbook.md').last()).toBeVisible();

  // The run is listed in Activity and opens with its steps.
  await page.getByRole('link', { name: 'Activity' }).first().click();
  await page.locator('table a', { hasText: 'How many days of paid leave' }).first().click();
  await expect(page.getByText('returned a result', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
});

test('signed-in shell: navigation works on this screen size', async ({ page, viewport }) => {
  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: 'My Agents' })).toBeVisible();
  const nav = viewport && viewport.width < 768 ? page.locator('.ag-bottom-nav') : page.locator('.ag-rail');
  await nav.getByRole('link', { name: 'Templates' }).click();
  await expect(page.getByRole('heading', { name: 'Templates' })).toBeVisible();
  await nav.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('Model connections')).toBeVisible();
});
