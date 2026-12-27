// Types shared by the main process, preload and renderer.
import type { EdgeDirection, KindColors, NodeSections } from './registry';

export type { EdgeDirection, KindColors, NodeSections };

export type Actor = 'user' | 'ai' | 'connector';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ProjectMeta {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  schemaVersion: number;
}

export interface ProjectInfo extends ProjectMeta {
  filePath: string;
}

export interface FlowRecord {
  id: string;
  /** The subflow node that owns this flow. Null for the root flow. */
  parentNodeId: string | null;
  /** The flow containing parentNodeId. Null for the root flow. */
  parentFlowId: string | null;
  name: string;
  description: string;
  viewport: Viewport | null;
  isRoot: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NodeRecord {
  id: string;
  flowId: string;
  /** Parent node for nested (sub) nodes inside the same flow. */
  parentId: string | null;
  /** What the node is: process, decision, input, output, resource, start or stop. */
  kind: string;
  /** Layout and styling preset: card or compact. */
  template: string;
  /** Which parts the node shows. */
  sections: NodeSections;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface EdgeRecord {
  id: string;
  flowId: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  type: string;
  label: string | null;
  /** Arrowheads: none, forward (at target), backward (at source) or both. */
  direction: EdgeDirection;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface FlowContents {
  flow: FlowRecord;
  nodes: NodeRecord[];
  edges: EdgeRecord[];
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface ChangeEvent {
  projectId: string;
  actor: Actor;
  op: string;
  flowIds: string[];
  nodeIds: string[];
  edgeIds: string[];
  history: HistoryState;
}

export interface SearchHit {
  nodeId: string;
  flowId: string;
  flowName: string;
  kind: string;
  text: string;
}

export interface RecentProject {
  filePath: string;
  name: string | null;
  exists: boolean;
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  authEnabled: boolean;
  error: string | null;
}

/** The user's colour mode choice. "system" follows the OS. */
export type ColorModeSetting = 'system' | 'light' | 'dark';

export interface AppSettingsView {
  colorMode: ColorModeSetting;
  keepInTray: boolean;
  traySupported: boolean;
  mcp: {
    enabled: boolean;
    port: number;
    authEnabled: boolean;
    token: string | null;
    allowedOrigins: string[];
  };
}

export type WindowContext =
  | { view: 'picker' }
  | { view: 'project'; project: ProjectInfo; lastFlowId: string | null };
