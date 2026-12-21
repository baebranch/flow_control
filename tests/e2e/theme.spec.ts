import { test, expect, type Page } from '@playwright/test';
import { addNode, cleanup, createProject, launch, node, tempDataDir } from './helpers';

test.afterEach(() => cleanup());

const ISLANDS = [
  '.designer-toolbar .island >> nth=0',
  '.react-flow__controls',
  '.island-panel',
  '.react-flow__minimap',
];

async function background(page: Page, selector: string): Promise<string> {
  return page.locator(selector).evaluate((el) => (globalThis as any).getComputedStyle(el).backgroundColor);
}

async function color(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().evaluate((el) => (globalThis as any).getComputedStyle(el).color);
}

test('every island follows the colour mode and all island buttons are 38px', async () => {
  const app = await launch(tempDataDir());
  try {
    const page = await createProject(app, 'Theme');
    await addNode(page, 'card', { title: 'Themed', body: '' });
    await node(page, 'Themed').click(); // show the node toolbar island too

    const expected = { dark: 'rgb(43, 48, 53)', light: 'rgb(248, 249, 250)' } as const;
    for (const mode of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: mode });
      await expect(page.locator('html')).toHaveAttribute('data-bs-theme', mode);
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      for (const selector of [...ISLANDS, '.react-flow__node-toolbar .island']) {
        expect(await background(page, selector), `${selector} in ${mode}`).toBe(expected[mode]);
      }
      // Button text uses the island foreground in both places.
      const fg = await color(page, '.designer-toolbar .island-btn');
      expect(await color(page, '.react-flow__controls-button')).toBe(fg);
      expect(await color(page, '.react-flow__node-toolbar .island-btn')).toBe(fg);
      if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `test-results/theme-${mode}.png` });
    }

    const heights = await page
      .locator('.designer-toolbar .island-btn, .react-flow__controls-button, .react-flow__node-toolbar .island-btn, .island-panel .island-btn')
      .evaluateAll((els) => els.map((el) => Math.round((el as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect().height)));
    expect(heights.length).toBeGreaterThan(10);
    expect(new Set(heights)).toEqual(new Set([38]));

    // The side panel uses its full width: the collapse button sits at the right edge.
    const panel = (await page.locator('.island-panel').boundingBox())!;
    const toggle = (await page.getByRole('button', { name: 'Collapse panel' }).boundingBox())!;
    expect(panel.x + panel.width - (toggle.x + toggle.width)).toBeLessThan(4);
  } finally {
    await app.close();
  }
});
