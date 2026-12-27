import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { ProjectManager } from '../../src/main/project-manager';

export const ROOT = path.resolve(import.meta.dirname, '../..');

const createdDirs: string[] = [];

export function tempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-e2e-'));
  createdDirs.push(dir);
  return dir;
}

/** Removes data dirs created by tempDataDir (each holds a Chromium profile of several MB). */
export function removeTempDirs(): void {
  for (const dir of createdDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      // A crashed app can still hold files; don't hide the real test failure behind this.
      console.warn(`Could not remove ${dir}: ${(err as Error).message}`);
    }
  }
}

const launchedApps: ElectronApplication[] = [];

/** FLOW_CONTROL_EXECUTABLE runs a packaged build instead of out/main (packaged smoke test). */
export async function launch(dataDir: string, extraArgs: string[] = []): Promise<ElectronApplication> {
  const executablePath = process.env.FLOW_CONTROL_EXECUTABLE;
  const env = { ...process.env, FLOW_CONTROL_DATA_DIR: dataDir } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(executablePath ? { executablePath, args: extraArgs } : { args: [ROOT, ...extraArgs] }),
    env,
    cwd: ROOT,
  });
  launchedApps.push(app);
  return app;
}

/** Closes every app a test launched (also after a failure), then removes its data dirs. */
export async function cleanup(): Promise<void> {
  await Promise.allSettled(launchedApps.splice(0).map((app) => app.close()));
  removeTempDirs();
}

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

export function writeSettings(dataDir: string, settings: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings));
}

/**
 * Optional: E2E_WINDOW=1024x600 sizes every project window, to reproduce small-screen CI runs.
 * In a short window the details panel (top right) is tall enough to cover the node toolbar of
 * nodes placed right of centre; 1024x768 is just tall enough to avoid that.
 */
const FORCED_SIZE = process.env.E2E_WINDOW?.match(/^(\d+)x(\d+)$/)?.slice(1).map(Number);

async function applyForcedSize(app: ElectronApplication, name: string): Promise<void> {
  if (!FORCED_SIZE) return;
  const [width, height] = FORCED_SIZE;
  await app.evaluate(
    ({ BrowserWindow }, { name: projectName, width: w, height: h }) => {
      BrowserWindow.getAllWindows()
        .find((win) => win.getTitle().endsWith(`${projectName} – Flow Control`))
        ?.setContentSize(w, h);
    },
    { name, width, height },
  );
}

/**
 * Collapses the details panel (top right) so it cannot cover the node toolbar, whatever the screen size.
 * A collapsed panel is also hidden from the accessibility tree, so its buttons no longer match role queries.
 */
export async function collapseDetailsPanel(page: Page): Promise<void> {
  const header = page.getByRole('button', { name: 'Details panel' });
  if ((await header.getAttribute('aria-expanded')) === 'true') await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.island-panel-body')).toBeHidden();
}

/** Waits for a window whose title marks it as a project window for the given name. */
export async function projectWindow(app: ElectronApplication, name: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const page of app.windows()) {
          if (page.isClosed()) continue;
          const title = await page.title().catch(() => '');
          if (title.endsWith(`${name} – Flow Control`)) {
            found = page;
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await found!.locator('.react-flow__pane').waitFor();
  await applyForcedSize(app, name);
  return found!;
}

export async function pickerWindow(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const page of app.windows()) {
          if (page.isClosed()) continue;
          if ((await page.locator('h1', { hasText: 'Projects' }).count().catch(() => 0)) > 0) {
            found = page;
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return found!;
}

export async function openWindowCount(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length);
}

export async function createProject(app: ElectronApplication, name: string): Promise<Page> {
  const picker = await pickerWindow(app);
  await picker.getByRole('button', { name: 'New project' }).click();
  await picker.getByLabel('Name').fill(name);
  await picker.getByRole('button', { name: 'Create', exact: true }).click();
  return projectWindow(app, name);
}

/** The create dialog choices behind the old node type names, so tests can say "a subflow" or "an input". */
const SHAPES: Record<string, { kind?: string; template?: string; subflow?: boolean }> = {
  card: {},
  default: { template: 'Compact' },
  input: { kind: 'Input', template: 'Compact' },
  output: { kind: 'Output', template: 'Compact' },
  source: { kind: 'Start' },
  subflow: { subflow: true },
};

export async function addNode(page: Page, type: string, fields: Record<string, string>): Promise<void> {
  const before = await page.locator('.react-flow__node').count();
  await page.getByRole('button', { name: 'New Node' }).click();
  const dialog = page.getByRole('dialog');
  const shape = SHAPES[type] ?? {};
  if (shape.kind) {
    await dialog.getByLabel('Kind').click();
    await dialog.getByRole('option', { name: shape.kind }).click();
  }
  if (shape.template) await dialog.getByLabel('Template').selectOption({ label: shape.template });
  if (shape.subflow) await dialog.getByLabel('Subflow').check();
  // A compact node has only a body; the old tests called it "label".
  for (const [field, value] of Object.entries(fields)) await dialog.getByLabel(field === 'label' ? 'body' : field, { exact: true }).fill(value);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click(); // not the body editor's "Create link"
  await expect(dialog).toBeHidden();
  await expect(page.locator('.react-flow__node')).toHaveCount(before + 1);
}

/** The node whose title or label is exactly `text`. */
export function node(page: Page, text: string) {
  return page.locator('.react-flow__node').filter({ has: page.getByText(text, { exact: true }) }).first();
}

/** Drags with real mouse events (React Flow needs pointer moves in steps). */
export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

export async function center(locator: ReturnType<Page['locator']>): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element not visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function moveNodeBy(page: Page, text: string, dx: number, dy: number): Promise<void> {
  const title = node(page, text).locator('.card-title, .source-node').first();
  const c = await center(title);
  await drag(page, c, { x: c.x + dx, y: c.y + dy });
}

export async function connect(page: Page, sourceText: string, targetText: string): Promise<void> {
  const source = node(page, sourceText).locator('.react-flow__handle[data-handleid="b"]');
  const target = node(page, targetText).locator('.react-flow__handle[data-handleid="t"]');
  await drag(page, await center(source), await center(target));
}

/** Reads a project file from the test process (WAL lets readers run beside the app). */
export function queryDb(file: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

/** Creates a project file outside the app, as another machine or a synced folder would. */
export function createProjectFile(dir: string, name: string): string {
  const pm = new ProjectManager(dir);
  const session = pm.create({ name });
  const file = session.filePath;
  pm.closeAll();
  return file;
}
