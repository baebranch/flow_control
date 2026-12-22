// Follows the OS light/dark setting. One attribute pair drives both Bootstrap
// (data-bs-theme) and React Flow (data-theme), so the canvas and the UI never disagree.
export type ColorMode = 'light' | 'dark';

export function applyTheme(mode: ColorMode, root: HTMLElement = document.documentElement): void {
  root.setAttribute('data-bs-theme', mode);
  root.setAttribute('data-theme', mode);
}

/** The mode currently applied to the document (set by applyTheme). */
export function currentTheme(root: HTMLElement = document.documentElement): ColorMode {
  return root.getAttribute('data-bs-theme') === 'dark' ? 'dark' : 'light';
}

/** Calls the listener whenever applyTheme changes the mode. Returns an unsubscribe function. */
export function onThemeChange(listener: (mode: ColorMode) => void, root: HTMLElement = document.documentElement): () => void {
  const observer = new MutationObserver(() => listener(currentTheme(root)));
  observer.observe(root, { attributes: true, attributeFilter: ['data-bs-theme'] });
  return () => observer.disconnect();
}

/** Applies the system color mode now and whenever it changes. Returns an unsubscribe function. */
export function followSystemTheme(win: Window = window): () => void {
  const query = win.matchMedia('(prefers-color-scheme: dark)');
  const update = () => applyTheme(query.matches ? 'dark' : 'light', win.document.documentElement);
  update();
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}
