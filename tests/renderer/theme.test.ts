import { describe, expect, it } from 'vitest';
import { applyTheme, followSystemTheme } from '../../src/renderer/src/theme';

function fakeWindow(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
  const root = document.createElement('html');
  const win = { matchMedia: () => query, document: { documentElement: root } } as unknown as Window;
  return { win, root, query, listeners, setDark: (v: boolean) => { query.matches = v; listeners.forEach((l) => l()); } };
}

describe('theme', () => {
  it('sets the Bootstrap and React Flow attributes together', () => {
    const root = document.createElement('html');
    applyTheme('dark', root);
    expect(root.getAttribute('data-bs-theme')).toBe('dark');
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('follows the system setting and its changes, and can unsubscribe', () => {
    const f = fakeWindow(true);
    const off = followSystemTheme(f.win);
    expect(f.root.getAttribute('data-bs-theme')).toBe('dark');
    f.setDark(false);
    expect(f.root.getAttribute('data-bs-theme')).toBe('light');
    expect(f.root.getAttribute('data-theme')).toBe('light');
    off();
    expect(f.listeners.size).toBe(0);
  });
});
