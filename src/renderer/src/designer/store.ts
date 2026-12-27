// One store per project window. Holds the flow chain (breadcrumb), the current
// flow's nodes/edges and history state. Actions read fresh state, so event
// handlers never close over stale values.
import { createContext, useContext, type CSSProperties } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { NodeChangeset, EdgeChangeset } from '@xyflow/react';
import type { FlowApi } from '../../../shared/api';
import type { ChangeEvent, EdgeDirection, FlowRecord, HistoryState, KindColors, ProjectInfo, Viewport } from '../../../shared/types';
import { DEFAULT_EDGE_DIRECTION, defaultKindColors } from '../../../shared/registry';
import { kindColor, toFlowEdge, toFlowNode, type FlowEdge, type FlowNode } from './convert';
import { errorMessage } from '../api';

export const HIGHLIGHT_MS = 2500;

export interface DesignerState {
  project: ProjectInfo | null;
  /** Root-to-current flow chain. The last entry is the current flow. */
  path: FlowRecord[];
  /** Previously visited flow ids, for the Back button. */
  visited: string[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  history: HistoryState;
  highlighted: string[];
  newEdgeType: string;
  newEdgeDirection: EdgeDirection;
  /** Highlight colour per node kind, from the project file. */
  kindColors: KindColors;
  loading: boolean;
  error: string | null;
  /** Incremented whenever a different flow is loaded, so the canvas can restore its viewport. */
  flowVersion: number;
}

export interface DesignerActions {
  init(project: ProjectInfo, lastFlowId: string | null): Promise<void>;
  openFlow(flowId: string, options?: { pushHistory?: boolean }): Promise<void>;
  back(): Promise<void>;
  reload(): Promise<void>;
  /** Re-reads imported files (syncing their copies), then reloads the flow. The Refresh button. */
  refresh(): Promise<void>;
  handleChange(event: ChangeEvent): Promise<void>;
  applyNodeChanges(changes: NodeChangeset<FlowNode>): void;
  applyEdgeChanges(changes: EdgeChangeset<FlowEdge>): void;
  /** Persists the final positions of a drag as one undo step. */
  persistDrag(nodes: { id: string; position: { x: number; y: number } }[]): Promise<void>;
  persistResize(nodeId: string, params: { x: number; y: number; width: number; height: number }): Promise<void>;
  persistViewport(viewport: Viewport): void;
  deleteElements(nodeIds: string[], edgeIds: string[]): Promise<void>;
  /** Saves colour overrides in the project file and restyles the canvas. */
  setKindColors(colors: Record<string, string>): Promise<void>;
  setNewEdgeType(type: string): void;
  setNewEdgeDirection(direction: EdgeDirection): void;
  setError(message: string | null): void;
  undo(): Promise<void>;
  redo(): Promise<void>;
  currentFlow(): FlowRecord | null;
  dispose(): void;
}

export type DesignerStore = StoreApi<DesignerState & DesignerActions>;

const EMPTY_HISTORY: HistoryState = { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };

export function createDesignerStore(api: FlowApi, options: { viewportDebounceMs?: number } = {}): DesignerStore {
  let viewportTimer: ReturnType<typeof setTimeout> | null = null;
  const highlightTimers = new Set<ReturnType<typeof setTimeout>>();
  let loadSeq = 0;

  return createStore<DesignerState & DesignerActions>((set, get) => {
    /** Runs an API call, surfacing errors in the UI instead of throwing. */
    const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        set({ error: errorMessage(err) });
        await get().reload();
        return undefined;
      }
    };

    const load = async (flowId: string, keepSelection: boolean) => {
      const seq = ++loadSeq;
      const [contents, path, history] = await Promise.all([api.getFlow(flowId), api.getFlowPath(flowId), api.getHistoryState()]);
      if (seq !== loadSeq) return; // a newer load won
      const state = get();
      const sameFlow = state.path.at(-1)?.id === flowId;
      const prevNodes = keepSelection && sameFlow ? new Map(state.nodes.map((n) => [n.id, n])) : new Map<string, FlowNode>();
      const prevEdges = keepSelection && sameFlow ? new Map(state.edges.map((e) => [e.id, e])) : new Map<string, FlowEdge>();
      const highlighted = new Set(state.highlighted);
      set({
        path,
        nodes: contents.nodes.map((n) => toFlowNode(n, prevNodes.get(n.id), highlighted.has(n.id), state.kindColors)),
        edges: contents.edges.map((e) => toFlowEdge(e, prevEdges.get(e.id))),
        history,
        loading: false,
        flowVersion: sameFlow ? state.flowVersion : state.flowVersion + 1,
      });
    };

    return {
      project: null,
      path: [],
      visited: [],
      nodes: [],
      edges: [],
      history: EMPTY_HISTORY,
      highlighted: [],
      newEdgeType: 'default',
      newEdgeDirection: DEFAULT_EDGE_DIRECTION,
      kindColors: defaultKindColors(),
      loading: true,
      error: null,
      flowVersion: 0,

      currentFlow: () => get().path.at(-1) ?? null,

      async init(project, lastFlowId) {
        set({ project, loading: true });
        try {
          set({ kindColors: await api.getKindColors() });
        } catch {
          // Keep the default colours; the canvas still works.
        }
        if (lastFlowId) {
          try {
            await load(lastFlowId, false);
            return;
          } catch {
            // The remembered flow was deleted since; fall back to the root flow.
          }
        }
        const root = await api.getRootFlow();
        await load(root.id, false);
      },

      async openFlow(flowId, { pushHistory = true } = {}) {
        const current = get().currentFlow();
        if (current?.id === flowId) return;
        try {
          await load(flowId, false);
        } catch (err) {
          set({ error: errorMessage(err) });
          return;
        }
        if (current && pushHistory) set({ visited: [...get().visited, current.id].slice(-50) });
        void api.setLastFlow(flowId).catch(() => undefined);
      },

      async back() {
        const visited = [...get().visited];
        const target = visited.pop() ?? get().path.at(-2)?.id;
        set({ visited });
        if (target) await get().openFlow(target, { pushHistory: false });
      },

      async reload() {
        const current = get().currentFlow();
        if (!current) return;
        try {
          await load(current.id, true);
        } catch {
          // The current flow was deleted (for example its subflow node was removed by AI).
          const path = get().path;
          for (let i = path.length - 2; i >= 0; i--) {
            try {
              await load(path[i].id, false);
              return;
            } catch {
              // keep walking up
            }
          }
          const root = await api.getRootFlow();
          await load(root.id, false);
        }
      },

      async refresh() {
        try {
          const { errors } = await api.refreshImports();
          if (errors.length > 0) {
            const files = errors.map((e) => `${e.path}: ${e.error}`).join('; ');
            set({ error: `${errors.length === 1 ? 'An imported file was' : `${errors.length} imported files were`} not refreshed. ${files}` });
          }
        } catch (err) {
          set({ error: errorMessage(err) });
        }
        await get().reload();
      },

      async handleChange(event) {
        set({ history: event.history });
        if (event.actor === 'ai' && event.nodeIds.length > 0) {
          set({ highlighted: [...new Set([...get().highlighted, ...event.nodeIds])] });
          const timer = setTimeout(() => {
            highlightTimers.delete(timer);
            const remove = new Set(event.nodeIds);
            set({
              highlighted: get().highlighted.filter((id) => !remove.has(id)),
              nodes: get().nodes.map((n) => (remove.has(n.id) && n.className ? { ...n, className: undefined } : n)),
            });
          }, HIGHLIGHT_MS);
          highlightTimers.add(timer);
        }
        const pathIds = new Set(get().path.map((f) => f.id));
        if (event.flowIds.some((id) => pathIds.has(id)) || event.op === 'undo' || event.op === 'redo') await get().reload();
      },

      applyNodeChanges(changes) {
        set({ nodes: changes.applyTo(get().nodes) });
      },

      applyEdgeChanges(changes) {
        set({ edges: changes.applyTo(get().edges) });
      },

      async persistDrag(nodes) {
        if (nodes.length === 0) return;
        await attempt(() => api.moveNodes(nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }))));
      },

      async persistResize(nodeId, params) {
        await attempt(() => api.moveNodes([{ id: nodeId, x: params.x, y: params.y, width: params.width, height: params.height }]));
      },

      persistViewport(viewport) {
        const flow = get().currentFlow();
        if (!flow) return;
        if (viewportTimer) clearTimeout(viewportTimer);
        viewportTimer = setTimeout(() => {
          viewportTimer = null;
          void api.setViewport(flow.id, viewport).catch(() => undefined);
        }, options.viewportDebounceMs ?? 400);
      },

      async deleteElements(nodeIds, edgeIds) {
        // Deleting nodes already removes their edges in the service.
        if (nodeIds.length > 0) {
          const removed = await attempt(() => api.deleteNodes(nodeIds));
          if (!removed) return;
          const gone = new Set(removed.edgeIds);
          edgeIds = edgeIds.filter((id) => !gone.has(id));
        }
        if (edgeIds.length > 0) await attempt(() => api.deleteEdges(edgeIds));
      },

      async setKindColors(colors) {
        const saved = await attempt(() => api.setKindColors(colors));
        if (!saved) return;
        set({
          kindColors: saved,
          nodes: get().nodes.map((n) => ({ ...n, style: { ...n.style, '--kind-color': kindColor(saved, n.data.kind) } as CSSProperties })),
        });
      },

      setNewEdgeType(type) {
        set({ newEdgeType: type });
      },

      setNewEdgeDirection(direction) {
        set({ newEdgeDirection: direction });
      },

      setError(message) {
        set({ error: message });
      },

      async undo() {
        await attempt(() => api.undo());
      },

      async redo() {
        await attempt(() => api.redo());
      },

      dispose() {
        if (viewportTimer) clearTimeout(viewportTimer);
        for (const t of highlightTimers) clearTimeout(t);
        highlightTimers.clear();
      },
    };
  });
}

export const DesignerContext = createContext<{ store: DesignerStore; api: FlowApi } | null>(null);

function useDesignerContext() {
  const ctx = useContext(DesignerContext);
  if (!ctx) throw new Error('DesignerContext missing');
  return ctx;
}

export function useDesigner<T>(selector: (state: DesignerState & DesignerActions) => T): T {
  return useStore(useDesignerContext().store, selector);
}

/** True inside a project window. Components shared with the project picker check this before using the designer hooks. */
export function useHasDesigner(): boolean {
  return useContext(DesignerContext) !== null;
}

export function useDesignerStore(): DesignerStore {
  return useDesignerContext().store;
}

export function useFlowApi(): FlowApi {
  return useDesignerContext().api;
}
