// Golden path through the real app: connect a model, create an agent, chat with it, give
// an agent documents and get a cited answer, find the runs in History.
//
// The server is the real backend serving the built web app (see ../serve.py). The only
// stand-in is the model: a scripted TEST DOUBLE that answers deterministically, so these
// tests prove the product's plumbing — not answer quality.

import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const MODEL_URL = process.env.E2E_MODEL_URL ?? 'http://127.0.0.1:9911/v1';
const MODEL_ID = 'scripted-test-model';
// Names are unique per run, so a reused server (E2E_NO_SERVER) never sees duplicates.
const RUN = Date.now().toString(36);
// Runs can wait in the queue while other tests' runs finish; allow for that.
const ANSWER = { timeout: 45_000 };
const tag = (info: { project: { name: string }; repeatEachIndex: number }) =>
  `${info.project.name}-${info.repeatEachIndex} ${RUN}`;

/**
 * The test-double connection for this project and run, added on first use. Tests in a
 * project run in order, so they share it: an account keeps at most 20 connections, and a
 * reused server (E2E_NO_SERVER) would otherwise fill up after a few runs.
 */
async function testModel(page: Page, info: { project: { name: string }; repeatEachIndex: number }): Promise<string> {
  const name = `Test double ${tag(info)}`;
  const response = await page.request.get('/api/v1/providers');
  expect(response.ok()).toBe(true);
  const { connections } = (await response.json()) as { connections: { name: string }[] };
  if (!connections.some((c) => c.name === name)) await addTestModel(page, name);
  return name;
}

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

/** On Create the model choice folds into a chip under the description: open it. */
async function openModelChoice(page: Page) {
  const chip = page.getByRole('button', { name: /^Model:/ });
  await chip.waitFor();
  if ((await chip.getAttribute('aria-expanded')) === 'false') await chip.click();
}

/** Open one of a project's tabs: the tab row on wide screens, the agent menu on phones. */
async function openTab(page: Page, label: string) {
  await page.locator('.ag-workspace-head').first().waitFor({ state: 'attached' });
  const tabs = page.locator('.ag-workspace-tabs');
  if (await tabs.isVisible()) {
    // Simple mode keeps some sections under "More"; they are one click away.
    const link = tabs.getByRole('link', { name: label, exact: true });
    if (!(await link.isVisible())) await tabs.locator('.ag-workspace-more > button').click();
    await link.click();
  } else {
    await page.locator('.ag-mobile-title .ag-mobile-titlebtn').click();
    await page.locator('#ag-agent-menu').getByRole('link', { name: label, exact: true }).click();
  }
}

async function chooseModel(page: Page, connection: string) {
  await openModelChoice(page);
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  const model = page.locator('#mp-model');
  await expect(model).toBeVisible();
  if ((await model.evaluate((el) => el.tagName)) === 'SELECT') await model.selectOption(MODEL_ID);
  else await model.fill(MODEL_ID);
}

/**
 * Both browser projects run at the same time as the same local user, so a test that changes
 * account-wide settings would see the other project's changes. Such tests take this lock
 * (a directory, which only one process can create) and run one at a time.
 */
async function withAccountLock<T>(body: () => Promise<T>): Promise<T> {
  const lock = join(tmpdir(), 'agent-generator-e2e-account.lock');
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // A lock left by a crashed run is removed after a minute.
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { recursive: true, force: true });
      } catch {
        /* released in the meantime */
      }
      if (Date.now() > deadline) throw new Error('Timed out waiting for the account settings lock');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  try {
    return await body();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

test.describe.configure({ mode: 'serial' });

test('describe → review → create → chat', async ({ page }, info) => {
  const connection = await testModel(page, info);

  await page.goto('/create');
  await expect(page.getByRole('heading', { name: 'What would you like to build?' })).toBeVisible();
  await page.locator('#prompt').fill('Answer questions about our product and keep replies short.');
  await chooseModel(page, connection);
  await page.getByRole('button', { name: /Create agent/ }).click();

  // Review: the plan came from the chosen model and nothing is saved until it is approved.
  const create = page.getByRole('button', { name: 'Approve and create' });
  await expect(create).toBeVisible(ANSWER);
  await page.getByLabel('Name').fill(`Product helper ${tag(info)}`);
  await create.click();
  // An agent that can run now opens in Chat.
  await expect(page).toHaveURL(/\/projects\/[^/]+\/chat$/);

  // Chat with the real runtime (the test double answers).
  await openTab(page, 'Chat');
  await page.getByLabel('Message').fill('What do you do? [[notools]]');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.ag-answer').last()).toContainText('Scripted answer to: What do you do?', ANSWER);
  await expect(page.getByRole('link', { name: 'Details' }).last()).toBeVisible();
});

test('template → upload a document → cited answer → activity', async ({ page }, info) => {
  const connection = await testModel(page, info);

  await page.goto('/templates'); // v0.2 address: must land in the Marketplace
  await page.getByRole('button', { name: /Use this template/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Handbook ${tag(info)}`);
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);

  // Upload a document in the Knowledge tab.
  await openTab(page, 'Knowledge');
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'handbook.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Leave policy\n\nEmployees get 25 days of paid leave per year.\n'),
  });
  await expect(page.getByText('handbook.md', { exact: true })).toBeVisible();
  await expect(page.getByText('ready', { exact: true })).toBeVisible(ANSWER);

  // Ask: the agent searches the document and cites it.
  await openTab(page, 'Chat');
  await page.getByLabel('Message').fill('How many days of paid leave do employees get?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.ag-answer').last()).toContainText('25 days', ANSWER);
  await expect(page.getByText('handbook.md').last()).toBeVisible();

  // The run is listed in the agent's History tab and opens with its steps.
  await openTab(page, 'History');
  await page.locator('table a', { hasText: 'How many days of paid leave' }).first().click();
  await expect(page.getByText('returned a result', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
});

test('signed-in shell: every destination is reachable on this screen size', async ({ page, viewport }) => {
  await page.goto('/agents'); // v0.2.1 address: must land in My agents
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('heading', { name: 'My agents' })).toBeVisible();
  const phone = Boolean(viewport && viewport.width < 768);
  const go = async (label: string) => {
    if (phone) {
      await page.getByRole('button', { name: 'Open navigation' }).click();
      await page.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name: label, exact: true }).click();
    } else {
      await page.locator('.ag-sidebar').getByRole('link', { name: label, exact: true }).click();
    }
  };
  await go('History');
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();
  await go('Templates');
  await expect(page).toHaveURL(/\/marketplace/);
  await go('Settings');
  await expect(page.getByText('Model connections')).toBeVisible();
  // Old bookmarks keep their place.
  await page.goto('/activity');
  await expect(page).toHaveURL(/\/history$/);
});

test('chat keeps unsent text per conversation; on phones the drawer manages focus', async ({ page, viewport }, info) => {
  const connection = await testModel(page, info);
  const phone = Boolean(viewport && viewport.width < 768);
  await page.goto('/marketplace');
  await page.getByRole('button', { name: /Use this template/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Drafts ${tag(info)}`);
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);

  await openTab(page, 'Chat');
  await page.getByLabel('Message').fill('First question [[notools]]');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.ag-answer').last()).toContainText('Scripted answer to: First question', ANSWER);
  // The conversation is in the address, so it can be linked to and found again.
  await expect(page).toHaveURL(/\/chat\?c=/);
  const thread = page.url();

  // Unsent text survives leaving the chat…
  await page.getByLabel('Message').fill('an unsent follow-up');
  await openTab(page, 'Knowledge');
  await page.goto(thread);
  await expect(page.getByLabel('Message')).toHaveValue('an unsent follow-up');
  await expect(page.locator('.ag-bubble-user')).toHaveCount(1);
  // …and belongs to its conversation: a new one starts empty, Back brings the text back.
  await page.getByRole('button', { name: phone ? 'New conversation' : 'New chat' }).first().click();
  await expect(page.locator('.ag-bubble-user')).toHaveCount(0);
  await expect(page.getByLabel('Message')).toHaveValue('');
  await page.goBack();
  await expect(page.locator('.ag-bubble-user')).toHaveCount(1);
  await expect(page.getByLabel('Message')).toHaveValue('an unsent follow-up');
  await page.getByLabel('Message').fill('');

  if (phone) {
    const menu = page.getByRole('button', { name: 'Open navigation' });
    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer.getByRole('button', { name: 'Close navigation' })).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  }
});

test('command palette opens with the keyboard and navigates', async ({ page, viewport }) => {
  test.skip(Boolean(viewport && viewport.width < 768), 'keyboard shortcut is a desktop interaction');
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'My agents' })).toBeVisible();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  // The shortcut listener attaches just after first paint; under load the first press can
  // arrive before it, so press again until the palette opens.
  await expect(async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await expect(palette).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await palette.getByRole('combobox').fill('history');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/history$/);
});

test('guided creation: customize the steps, then preview the generated project', async ({ page }) => {
  await page.goto('/create');
  await page.locator('#prompt').fill('Research a topic on the web and write a short briefing with numbered sources.');
  await openModelChoice(page);
  const connection = page.locator('#mp-connection');
  if (await connection.isVisible()) await connection.selectOption({ label: 'No model (draft from keywords)' });
  await page.getByRole('button', { name: /Create agent/ }).click();

  // Fast path lands on the review; the server generated a preview of the exact spec.
  await expect(page.getByRole('heading', { name: 'Review your agent' })).toBeVisible();
  await expect(page.getByText('preview ready')).toBeVisible(ANSWER);

  await page.getByRole('button', { name: 'Customize step by step' }).click();
  await expect(page.getByRole('heading', { name: 'Framework and structure' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /^LangGraph/ })).toHaveAttribute('aria-checked', 'true');
  // Frameworks without a generator are explained, never selectable.
  await expect(page.getByRole('radio', { name: /^AutoGen/ })).toBeDisabled();

  await page.getByRole('button', { name: /Next: Agents & tasks/ }).click();
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.locator('#task-step').fill('Check the briefing for claims without a source.');
  await page.locator('#task-out-step').fill('A list of unsupported claims');
  await page.getByRole('button', { name: /Next: Tools & memory/ }).click();
  await expect(page.getByRole('heading', { name: 'Tools, documents and memory' })).toBeVisible();
  await page.getByRole('button', { name: /Next: Safety & limits/ }).click();
  await expect(page.getByRole('heading', { name: 'Safety and limits' })).toBeVisible();
  await page.getByRole('button', { name: /Next: Review/ }).click();

  await expect(page.getByText('Check the briefing for claims without a source.')).toBeVisible();
  await expect(page.getByText('preview ready')).toBeVisible(ANSWER);
  await page.getByRole('tab', { name: /^Files/ }).click();
  const files = page.getByRole('navigation', { name: 'Generated files' });
  await expect(files.getByRole('button', { name: /Dockerfile/ })).toBeVisible();
  await page.getByRole('tab', { name: 'Checks' }).click();
  await expect(page.getByText('Specification hash')).toBeVisible();
});

test('pipeline: add a step in the list view and save it as a new version', async ({ page }) => {
  await page.goto('/create');
  await page.locator('#prompt').fill('Summarize a pasted text into three bullet points.');
  await openModelChoice(page);
  const connection = page.locator('#mp-connection');
  if (await connection.isVisible()) await connection.selectOption({ label: 'No model (draft from keywords)' });
  await page.getByRole('button', { name: /Create agent/ }).click();
  await page.getByLabel('Name').fill('Pipeline edit check');
  await page.getByRole('button', { name: 'Approve and create' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const agentId = new URL(page.url()).pathname.split('/').pop();

  await page.goto(`/pipeline/${agentId}`);
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await page.getByRole('button', { name: 'Add step' }).click();
  const step = page.locator('details.pl-list-item[open][data-selected="true"]');
  await step.getByLabel('What this step does').fill('Check the bullet points against the original text.');
  await step.getByLabel('What it produces').fill('Corrected bullet points');

  await page.getByRole('button', { name: /Review & save/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Save as a new version' });
  await dialog.getByRole('button', { name: 'Save new version' }).click();
  // The server stored version 2, and its hash equals the browser's hash of the reviewed draft.
  await expect(page.getByText('Saved as version 2').first()).toBeVisible(ANSWER);
  await expect(page.getByText('It matches the draft you reviewed.')).toBeVisible();
});

test('account defaults reach a new agent and are named in the review', async ({ page }) => {
  // Account defaults are shared by both projects: change them under the lock.
  await withAccountLock(async () => {
    await page.goto('/settings/defaults');
    await page.locator('#def-max_steps').fill('3');
    await page.getByRole('button', { name: 'Save defaults' }).click();
    await expect(page.getByText('Defaults saved')).toBeVisible();
    try {
      await page.goto('/create');
      await page.locator('#prompt').fill('Turn meeting notes into a list of action items.');
      await openModelChoice(page);
      const connection = page.locator('#mp-connection');
      if (await connection.isVisible()) await connection.selectOption({ label: 'No model (draft from keywords)' });
      await page.getByRole('button', { name: /Create agent/ }).click();
      await expect(page.getByText('Your defaults were applied')).toBeVisible();
      await expect(page.getByText(/3 turns per step/)).toBeVisible();
    } finally {
      // One local user is shared by every test: put the account defaults back.
      await page.goto('/settings/defaults');
      await page.getByRole('button', { name: 'Clear all' }).click();
      await page.getByRole('button', { name: 'Save defaults' }).click();
      await expect(page.getByText('Defaults saved')).toBeVisible();
    }
  });
});

test('test lab: a case passes on a real run, then opens in the Run console', async ({ page }, info) => {
  const connection = await testModel(page, info);
  await page.goto('/marketplace');
  await page.getByRole('button', { name: /Use this template/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Lab ${tag(info)}`);
  await page.locator('#mp-connection').selectOption({ label: `${connection} · Local` });
  await dialog.getByRole('button', { name: 'Create agent' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const agentId = new URL(page.url()).pathname.split('/')[2];

  // Write a case: its input and what the answer must contain. Saved on the server.
  await page.goto(`/test/${agentId}`);
  await expect(page.getByRole('heading', { name: 'Test Lab' })).toBeVisible();
  await page.getByRole('button', { name: 'New case' }).first().click();
  const editor = page.getByRole('dialog');
  await editor.locator('#tc-name').fill('Says what it does');
  await editor.locator('#tc-input').fill('What do you do? [[notools]]');
  await editor.locator('#tc-a0-type').selectOption('output_contains');
  await editor.locator('#tc-a0-v').fill('Scripted answer');
  await editor.getByRole('button', { name: 'Save test case' }).click();
  await expect(page.getByText('Says what it does')).toBeVisible();

  // Running it starts a fresh real run, then the server evaluates the assertions.
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByText('Passed 1/1')).toBeVisible(ANSWER);

  // The run it used opens in the Run console with its answer.
  await page.getByRole('button', { name: /Details/ }).first().click();
  await page.getByRole('link', { name: 'Open in Run console' }).click();
  await expect(page).toHaveURL(new RegExp(`/run/${agentId}\\?run=`));
  await expect(page.getByText('Scripted answer to: What do you do?').first()).toBeVisible(ANSWER);
});
