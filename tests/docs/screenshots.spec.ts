// Regenerates the README screenshots: npm run docs:screenshots
// Builds a demo project, opens it in the real app and captures light and dark versions.
//
// The demo keeps the top-right corner empty (the details panel sits there) and the view is
// zoomed out a little so the minimap (bottom right) and controls (bottom left) cover nothing.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { ProjectManager } from '../../src/main/project-manager';
import { cleanup, launch, node, projectWindow, tempDataDir, writeSettings } from '../e2e/helpers';

const OUT = path.resolve(import.meta.dirname, '../../docs/images');
const PROJECT = 'Order Fulfilment';

test.afterEach(() => cleanup());

const RIGHT_TO_LEFT = { from: 'f', to: 'e' }; // right side of the source to the left side of the target
const LEFT_SIDE = { from: 'g', to: 'h' }; // left side of the source to the right side of the target
const DOWN = { from: 'b', to: 'a' }; // bottom of the source to the top of the target

function buildDemo(dir: string): string {
  const pm = new ProjectManager(dir);
  const session = pm.create({ name: PROJECT, description: 'How an online order flows through the business.' });
  const svc = session.service;
  const root = svc.getRootFlow().id;

  const card = (flowId: string, title: string, body: string, x: number, y: number) =>
    svc.createNode({ flowId, type: 'card', data: { title, body }, x, y, width: 200, height: 110 });
  const step = (flowId: string, label: string, x: number, y: number) =>
    svc.createNode({ flowId, type: 'default', data: { label }, x, y, width: 180, height: 56 });
  const sub = (flowId: string, title: string, body: string, x: number, y: number) =>
    svc.createNode({ flowId, type: 'subflow', data: { title, body }, x, y, width: 200, height: 140 });
  const link = (flowId: string, source: string, target: string, handles: { from: string; to: string }, label?: string) =>
    svc.createEdge({ flowId, source, target, sourceHandle: handles.from, targetHandle: handles.to, label: label ?? null });

  // Top level. Columns at x = 0, 260, 520; the top-right cell is left empty on purpose.
  const customer = step(root, 'Customer places order', 0, 27);
  const api = card(root, 'Order API', 'Validates the cart and **stores** the order', 260, 0);
  const payments = sub(root, 'Payments', 'Card and wallet providers', 260, 215);
  const fulfilment = sub(root, 'Fulfilment', 'Pick, pack and ship', 520, 200);
  const notify = card(root, 'Notifications', 'Receipts by email and SMS', 0, 230);
  link(root, customer.id, api.id, RIGHT_TO_LEFT);
  link(root, api.id, payments.id, DOWN, 'charge');
  link(root, payments.id, fulfilment.id, RIGHT_TO_LEFT, 'paid');
  link(root, payments.id, notify.id, LEFT_SIDE, 'receipt');

  // One level down, inside Fulfilment. Again nothing in the top-right cell.
  const inner = String(fulfilment.data.flowId);
  const pick = card(inner, 'Pick items', 'Walk the warehouse list', 0, 0);
  const pack = card(inner, 'Pack', '*Box*, weigh\nand label', 270, 0);
  const courier = card(inner, 'Courier booking', 'Reserve a pickup slot', 270, 200);
  const ship = card(inner, 'Ship', 'Hand over to the courier', 540, 200);
  link(inner, pick.id, pack.id, RIGHT_TO_LEFT);
  link(inner, pack.id, courier.id, DOWN, 'ready');
  link(inner, courier.id, ship.id, RIGHT_TO_LEFT, 'booked');

  const file = session.filePath;
  pm.closeAll();
  return file;
}

async function shoot(page: Page, name: string, mode: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: mode });
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', mode);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `${name}-${mode}.png`) });
}

/** Fit the flow, then zoom out twice so the corner panels cover nothing. Uses only the control buttons. */
async function frame(page: Page) {
  await page.getByRole('button', { name: 'fit view' }).click();
  await page.waitForTimeout(500);
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'zoom out' }).click();
    await page.waitForTimeout(500);
  }
}

test('README screenshots', async ({ browserName: _browser }, testInfo) => {
  testInfo.setTimeout(120_000);
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = tempDataDir();
  const file = buildDemo(path.join(dataDir, 'projects'));
  writeSettings(dataDir, { openProjects: [file] });

  const app = await launch(dataDir);
  const page = await projectWindow(app, PROJECT);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 680));
  await expect(page.locator('.react-flow__node')).toHaveCount(5);

  // Overview with a node selected, so the node actions and the details panel show.
  await frame(page);
  await node(page, 'Order API').locator('.card-title').click();
  await expect(page.locator('.react-flow__node-toolbar')).toBeVisible();
  await shoot(page, 'overview', 'light');
  await shoot(page, 'overview', 'dark');

  // One level down, through the subflow node.
  await page.locator('.react-flow__pane').click({ position: { x: 1000, y: 620 } });
  await node(page, 'Fulfilment').getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.breadcrumb-item')).toHaveText([PROJECT, 'Fulfilment']);
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await frame(page);
  await shoot(page, 'nested', 'light');
  await shoot(page, 'nested', 'dark');
});
