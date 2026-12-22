// Sandboxed preload: exposes only the typed window.flow API. No Node or ipcRenderer access leaks to the page.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { channelFor, EVENTS, INVOKE_METHODS, type FlowApi } from '../shared/api';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const invokers = Object.fromEntries(
  INVOKE_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(channelFor(method), ...args)]),
);

const api = {
  ...invokers,
  onChanged: (listener) => subscribe(EVENTS.changed, listener),
  onMcpStatus: (listener) => subscribe(EVENTS.mcpStatus, listener),
  onOpenSettings: (listener) => subscribe(EVENTS.openSettings, () => listener()),
} as FlowApi;

contextBridge.exposeInMainWorld('flow', api);
