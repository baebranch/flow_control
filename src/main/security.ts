// Electron hardening helpers. URL checks are pure functions for testing.

export interface AppOrigin {
  /** Dev server URL (electron-vite dev), if any. */
  devUrl: string | null;
  /** file:// URL of the built renderer index.html. */
  rendererFileUrl: string;
}

/** True when url is the app's own renderer page (any hash or query). */
export function isAppUrl(url: string, origin: AppOrigin): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (origin.devUrl) {
    const dev = new URL(origin.devUrl);
    if (parsed.protocol === dev.protocol && parsed.host === dev.host) return true;
  }
  if (parsed.protocol !== 'file:') return false;
  const expected = new URL(origin.rendererFileUrl);
  const norm = (p: string) => decodeURIComponent(p).replace(/\\/g, '/').toLowerCase();
  return norm(parsed.pathname) === norm(expected.pathname);
}

export interface SenderFrameLike {
  url: string;
  parent: unknown | null;
}

/** IPC calls are accepted only from the top frame of an app page. */
export function isTrustedSender(frame: SenderFrameLike | null | undefined, origin: AppOrigin): boolean {
  if (!frame) return false;
  if (frame.parent) return false;
  return isAppUrl(frame.url, origin);
}

export function contentSecurityPolicy(devUrl: string | null): string {
  const dev = devUrl ? new URL(devUrl) : null;
  const devHost = dev ? `${dev.protocol}//${dev.host}` : '';
  const devWs = dev ? `ws://${dev.host}` : '';
  return [
    "default-src 'self'",
    // Vite's React refresh preamble is an inline script in dev only.
    `script-src 'self'${dev ? ` ${devHost} 'unsafe-inline'` : ''}`,
    `style-src 'self' 'unsafe-inline'${dev ? ` ${devHost}` : ''}`,
    `img-src 'self' data:${dev ? ` ${devHost}` : ''}`,
    `font-src 'self' data:${dev ? ` ${devHost}` : ''}`,
    `connect-src 'self'${dev ? ` ${devHost} ${devWs}` : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
