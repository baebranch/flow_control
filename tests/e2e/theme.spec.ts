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
    const nodeColours = {
      dark: { bg: 'rgb(43, 48, 53)', fg: 'rgb(222, 226, 230)' },
      light: { bg: 'rgb(255, 255, 255)', fg: 'rgb(33, 37, 41)' },
    } as const;
    for (const mode of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: mode });
      await expect(page.locator('html')).toHaveAttribute('data-bs-theme', mode);
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      for (const selector of [...ISLANDS, '.react-flow__node-toolbar .island']) {
        expect(await background(page, selector), `${selector} in ${mode}`).toBe(expected[mode]);
      }
      // Nodes follow the colour mode: light text on a dark node in dark mode, dark text on a white node in light mode.
      expect(await background(page, '.react-flow__node-card'), `node background in ${mode}`).toBe(nodeColours[mode].bg);
      expect(await color(page, '.react-flow__node-card .card-body'), `node text in ${mode}`).toBe(nodeColours[mode].fg);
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

    // One button style: the controls (bottom left) and toolbar (top left) buttons have the same rounded corners.
    const radius = (selector: string) => page.locator(selector).first().evaluate((el) => (globalThis as any).getComputedStyle(el).borderRadius);
    const toolbarRadius = await radius('.designer-toolbar .island-btn');
    expect(toolbarRadius).not.toBe('0px');
    expect(await radius('.react-flow__controls-button')).toBe(toolbarRadius);
    expect(await radius('.island-panel-header')).toBe(toolbarRadius);

    // The whole header bar is the button: it fills the panel, shows the six-square icon, and toggles the body.
    const header = page.getByRole('button', { name: 'Details panel' });
    await expect(header.getByTestId('details-icon').locator('rect')).toHaveCount(6);
    // The icon is filled (currentColor) and follows the text colour, like the other icons.
    const iconFill = await header.getByTestId('details-icon').evaluate((el) => (globalThis as any).getComputedStyle(el).fill);
    expect(iconFill).toBe(await color(page, '.island-panel-header'));
    const panel = (await page.locator('.island-panel').boundingBox())!;
    const bar = (await header.boundingBox())!;
    expect(panel.width - bar.width).toBeLessThan(10); // only the island's own inset and border
    await expect(page.locator('.island-panel-body')).toBeVisible();
    const openHeight = panel.height;
    const duration = await page.locator('.island-panel-collapse').evaluate((el) => (globalThis as any).getComputedStyle(el).transitionDuration);
    expect(duration).toContain('0.2s'); // collapse animates (reduced-motion users get none)
    await header.click({ position: { x: bar.width / 2, y: bar.height / 2 } }); // middle of the bar, away from both icons
    await expect(page.locator('.island-panel-body')).toBeHidden();
    await expect.poll(async () => (await page.locator('.island-panel').boundingBox())!.height).toBeLessThan(openHeight / 2);
    // Collapsed: the header has the same space on all four sides (the island's border plus inset).
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    await expect
      .poll(async () => {
        const cp = await box('.island-panel');
        const ch = await box('.island-panel-header');
        const sides = [ch.y - cp.y, cp.x + cp.width - (ch.x + ch.width), cp.y + cp.height - (ch.y + ch.height), ch.x - cp.x];
        return Math.max(...sides) - Math.min(...sides);
      })
      .toBeLessThanOrEqual(1);
    await header.click({ position: { x: 20, y: bar.height / 2 } }); // on the dots
    await expect(page.locator('.island-panel-body')).toBeVisible();
    await expect.poll(async () => Math.round((await page.locator('.island-panel').boundingBox())!.height)).toBe(Math.round(openHeight));
  } finally {
    await app.close();
  }
});
