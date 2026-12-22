import type { FlowApi } from '../../shared/api';

declare global {
  interface Window {
    flow: FlowApi;
  }
}

/** The preload-provided API. Tests replace it through the store factory instead of touching window. */
export function getApi(): FlowApi {
  return window.flow;
}

/** Strips Electron's "Error invoking remote method 'flow:x': Error: " prefix. */
export function errorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
