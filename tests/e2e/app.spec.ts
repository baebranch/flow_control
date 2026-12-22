import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  addNode,
  center,
  connect,
  createProject,
  drag,
  freePort,
  launch,
  moveNodeBy,
  node,
  openWindowCount,
  pickerWindow,
  projectWindow,
  createProjectFile,
  queryDb,
  cleanup,
  collapseDetailsPanel,
  ROOT,
  tempDataDir,
  writeSettings,
} from './helpers';

test.afterEach(() => cleanup());

test('first start shows the picker; creating a project opens it in its own window', async () => {
  const dataDir = tempDataDir();
  const app = await launch(dataDir);
  try {
    const picker = await pickerWindow(app);
    await expect(picker.getByText('No recent projects')).toBeVisible();
    const page = await createProject(app, 'Alpha');
    await expect(page.locator('.breadcrumb-item')).toHaveText(['Alpha']);
    await expect.poll(() => openWindowCount(app)).toBe(1); // picker closed
    expect(fs.readdirSync(path.join(dataDir, 'projects'))).toContain('alpha.flow');
    expect(fs.existsSync(path.join(dataDir, 'settings.json'))).toBe(true);
  } finally {
    await app.close();
  }
});

test('create, edit, move, connect, reconnect and delete; nested subflows; undo/redo; state survives a restart', async () => {
  const dataDir = tempDataDir();
  let app = await launch(dataDir);
  let page = await createProject(app, 'Bravo');
  await collapseDetailsPanel(page); // it would cover the node toolbar on a small screen

  // One node of every type.
  await addNode(page, 'card', { title: 'API', body: 'gateway' });
  await moveNodeBy(page, 'API', -250, -150);
  await addNode(page, 'card', { title: 'DB', body: 'storage' });
  await moveNodeBy(page, 'DB', -250, 150);
  await addNode(page, 'default', { label: 'Default node' });
  await moveNodeBy(page, 'Default node', 250, -200);
  await addNode(page, 'input', { label: 'Input node' });
  await moveNodeBy(page, 'Input node', 250, -100);
  await addNode(page, 'output', { label: 'Output node' });
  await moveNodeBy(page, 'Output node', 250, 0);
  await addNode(page, 'source', { title: 'Source node', body: 's' });
  await moveNodeBy(page, 'Source node', 250, 120);
  await addNode(page, 'subflow', { title: 'Storage', body: 'details' });
  await expect(page.locator('.react-flow__node')).toHaveCount(7);

  // Connect API -> DB.
  await connect(page, 'API', 'DB');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  const projectFile = path.join(dataDir, 'projects', 'bravo.flow');
  const dbId = await node(page, 'DB').getAttribute('data-id');
  const apiId = await node(page, 'API').getAttribute('data-id');
  // Cards have a source and a target handle at the same spot on each side, so the stored
  // direction depends on which one catches the pointer. Check the two ends, not the direction.
  await expect
    .poll(() => queryDb(projectFile, 'SELECT source, target FROM edges').map((e) => [e.source, e.target].sort()))
    .toEqual([[apiId, dbId].sort()]);

  // Reconnect: drag the edge's target end onto the Default node.
  const defaultId = await node(page, 'Default node').getAttribute('data-id');
  const updater = page.locator('.react-flow__edgeupdater-target').first();
  await drag(page, await center(updater), await center(node(page, 'Default node').locator('.react-flow__handle.target[data-handleid="a"]')));
  await expect.poll(() => queryDb(projectFile, 'SELECT target FROM edges').map((e) => e.target)).toEqual([defaultId]);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // Edit a node.
  await node(page, 'API').click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('dialog').getByLabel('title', { exact: true }).fill('API v2');
  await page.getByRole('dialog').getByRole('button', { name: 'Update' }).click();
  await expect(node(page, 'API v2')).toBeVisible();

  // Delete a node with the toolbar, then undo and redo it.
  await node(page, 'Output node').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(6);
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.react-flow__node')).toHaveCount(7);
  await page.keyboard.press('Control+y');
  await expect(page.locator('.react-flow__node')).toHaveCount(6);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(7);

  // Open the subflow, add a nested subflow, go two levels deep, then back via the breadcrumb.
  await node(page, 'Storage').getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.breadcrumb-item')).toHaveText(['Bravo', 'Storage']);
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  await addNode(page, 'subflow', { title: 'Disks', body: '' });
  await node(page, 'Disks').getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.breadcrumb-item')).toHaveText(['Bravo', 'Storage', 'Disks']);
  await addNode(page, 'default', { label: 'SSD' });
  await page.locator('.breadcrumb-item').first().click();
  await expect(page.locator('.breadcrumb-item')).toHaveText(['Bravo']);
  await expect(page.locator('.react-flow__node')).toHaveCount(7);

  // Zoom in so there is a non-default viewport to restore, then wait for the debounced save.
  await page.getByRole('button', { name: 'Zoom In' }).click();
  await page.waitForTimeout(800);
  const viewportTransform = () => page.locator('.react-flow__viewport').evaluate((el) => (el as unknown as { style: { transform: string } }).style.transform);
  const transform = await viewportTransform();
  const apiBox = await node(page, 'API v2').boundingBox();

  // Restart: the project window is restored with its nodes, edges, positions and viewport.
  await app.close();
  app = await launch(dataDir);
  page = await projectWindow(app, 'Bravo');
  await collapseDetailsPanel(page); // the panel opens expanded in every new window
  await expect(page.locator('.react-flow__node')).toHaveCount(7);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect.poll(() => page.locator('.react-flow__viewport').evaluate((el) => (el as unknown as { style: { transform: string } }).style.transform)).toBe(transform);
  const restoredBox = await node(page, 'API v2').boundingBox();
  expect(Math.round(restoredBox!.x)).toBe(Math.round(apiBox!.x));
  expect(Math.round(restoredBox!.y)).toBe(Math.round(apiBox!.y));

  // Deleting the subflow removes all three levels; undo brings them back.
  await node(page, 'Storage').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(6);
  await page.getByRole('button', { name: 'Undo' }).click();
  await node(page, 'Storage').getByRole('button', { name: 'Open' }).click();
  await node(page, 'Disks').getByRole('button', { name: 'Open' }).click();
  await expect(node(page, 'SSD')).toBeVisible();
  await app.close();
});

test('two projects in two windows; opening an open project focuses it; second launch hands off its file', async () => {
  const dataDir = tempDataDir();
  const app = await launch(dataDir);
  try {
    const one = await createProject(app, 'One');
    await addNode(one, 'default', { label: 'in one' });

    await one.getByRole('button', { name: 'Projects' }).click();
    const two = await createProject(app, 'Two');
    await addNode(two, 'default', { label: 'in two' });
    await expect.poll(() => openWindowCount(app)).toBe(2);

    // Both stay editable and separate.
    await addNode(one, 'default', { label: 'second in one' });
    await expect(one.locator('.react-flow__node')).toHaveCount(2);
    await expect(two.locator('.react-flow__node')).toHaveCount(1);

    // Opening "One" again from the picker focuses the existing window instead of opening a third.
    await two.getByRole('button', { name: 'Projects' }).click();
    const picker = await pickerWindow(app);
    await picker.getByTestId('recent-project').filter({ hasText: 'One' }).locator('.card-body').click();
    await expect.poll(() => openWindowCount(app)).toBe(2);

    // A second launch with a .flow path opens it in the running instance.
    const extra = createProjectFile(path.join(dataDir, 'elsewhere'), 'Handoff');
    const electronBin = (await import('electron')).default as unknown as string;
    const second = spawn(process.env.FLOW_CONTROL_EXECUTABLE ?? electronBin, process.env.FLOW_CONTROL_EXECUTABLE ? [extra] : [ROOT, extra], {
      env: { ...process.env, FLOW_CONTROL_DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    const exited = new Promise<number | null>((r) => second.on('exit', (code) => r(code)));
    await projectWindow(app, 'Handoff');
    expect(await exited).toBe(0); // the second instance quit after handing off
    await expect.poll(() => openWindowCount(app)).toBe(3);
  } finally {
    await app.close();
  }
});

test('an MCP tool call changes the open window and undo reverts it', async () => {
  const dataDir = tempDataDir();
  const port = await freePort();
  writeSettings(dataDir, { mcp: { enabled: true, port } });
  const app = await launch(dataDir);
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  try {
    const page = await createProject(app, 'Charlie');
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));

    const projects = JSON.parse(((await client.callTool({ name: 'list_projects', arguments: {} })).content as { text: string }[])[0].text);
    expect(projects.open[0]).toMatchObject({ name: 'Charlie', focused: true });

    const result = await client.callTool({ name: 'create_node', arguments: { type: 'card', data: { title: 'From AI', body: 'hello' }, x: 100, y: 100 } });
    expect(result.isError).toBeFalsy();
    await expect(node(page, 'From AI')).toBeVisible();
    await expect(page.locator('.react-flow__node.ai-highlight')).toHaveCount(1);

    await client.callTool({ name: 'undo', arguments: {} });
    await expect(page.locator('.react-flow__node')).toHaveCount(0);

    // Browser-originated requests are refused even with auth off.
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
  } finally {
    await client.close().catch(() => undefined);
    await app.close();
  }
});

test('settings modal turns the MCP server on and shows its URL', async () => {
  const dataDir = tempDataDir();
  const port = await freePort();
  writeSettings(dataDir, { mcp: { enabled: false, port } });
  const app = await launch(dataDir);
  try {
    const picker = await pickerWindow(app);
    await picker.getByTitle('Settings').click();
    await picker.getByLabel('Enable MCP server').click();
    await expect(picker.getByLabel('Enable MCP server')).toBeChecked();
    await expect(picker.getByTestId('mcp-status')).toContainText(`http://127.0.0.1:${port}/mcp`);
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    // The switch is controlled by saved settings, so it flips after the IPC round trip.
    await picker.getByLabel('Require a bearer token').click();
    await expect(picker.getByLabel('Require a bearer token')).toBeChecked();
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(401);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    expect(saved.mcp).toMatchObject({ enabled: true, authEnabled: true });
    expect(saved.mcp.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  } finally {
    await app.close();
  }
});
