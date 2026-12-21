// Tracks windowId <-> projectId. Electron-free so it can be unit tested with fakes.

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The subset of BrowserWindow the manager uses. */
export interface ManagedWindow {
  readonly id: number;
  focus(): void;
  show(): void;
  restore(): void;
  isMinimized(): boolean;
  isDestroyed(): boolean;
  close(): void;
  getBounds(): Bounds;
  send(channel: string, payload: unknown): void;
  on(event: 'focus' | 'close' | 'closed', listener: () => void): void;
}

export type WindowKind = 'picker' | 'project';

export interface WindowRequest {
  kind: WindowKind;
  projectId: string | null;
  bounds: Bounds | null;
}

interface Entry {
  kind: WindowKind;
  projectId: string | null;
  win: ManagedWindow;
}

export class WindowManager {
  private readonly entries = new Map<number, Entry>();
  private focusOrder: number[] = [];
  private readonly closedListeners = new Set<(info: { windowId: number; kind: WindowKind; projectId: string | null; bounds: Bounds | null }) => void>();

  constructor(private readonly factory: (request: WindowRequest) => ManagedWindow) {}

  /** Opens a window for the project, or focuses the existing one. */
  openProject(projectId: string, bounds: Bounds | null = null): { win: ManagedWindow; created: boolean } {
    const existing = this.windowFor(projectId);
    if (existing) {
      this.reveal(existing);
      return { win: existing, created: false };
    }
    return { win: this.create({ kind: 'project', projectId, bounds }), created: true };
  }

  /** Shows the single project picker window. */
  showPicker(): ManagedWindow {
    const existing = [...this.entries.values()].find((e) => e.kind === 'picker');
    if (existing) {
      this.reveal(existing.win);
      return existing.win;
    }
    return this.create({ kind: 'picker', projectId: null, bounds: null });
  }

  /** Turns a window into a project window (picker -> project, or Save as). */
  assign(windowId: number, projectId: string): void {
    const entry = this.entries.get(windowId);
    if (!entry) return;
    entry.kind = 'project';
    entry.projectId = projectId;
  }

  get(windowId: number): { kind: WindowKind; projectId: string | null } | undefined {
    const entry = this.entries.get(windowId);
    return entry ? { kind: entry.kind, projectId: entry.projectId } : undefined;
  }

  windowFor(projectId: string): ManagedWindow | undefined {
    for (const entry of this.entries.values()) {
      if (entry.projectId === projectId && !entry.win.isDestroyed()) return entry.win;
    }
    return undefined;
  }

  /** Most recently focused project window's project, else the only open project. */
  focusedProjectId(): string | null {
    for (let i = this.focusOrder.length - 1; i >= 0; i--) {
      const entry = this.entries.get(this.focusOrder[i]);
      if (entry?.projectId) return entry.projectId;
    }
    const projects = this.projectIds();
    return projects.length === 1 ? projects[0] : null;
  }

  projectIds(): string[] {
    return [...this.entries.values()].map((e) => e.projectId).filter((id): id is string => id !== null);
  }

  count(): number {
    return this.entries.size;
  }

  sendToProject(projectId: string, channel: string, payload: unknown): void {
    for (const entry of this.entries.values()) {
      if (entry.projectId === projectId && !entry.win.isDestroyed()) entry.win.send(channel, payload);
    }
  }

  broadcast(channel: string, payload: unknown): void {
    for (const entry of this.entries.values()) if (!entry.win.isDestroyed()) entry.win.send(channel, payload);
  }

  showAll(): void {
    for (const entry of this.entries.values()) this.reveal(entry.win);
  }

  closeAll(): void {
    for (const entry of [...this.entries.values()]) entry.win.close();
  }

  onClosed(listener: (info: { windowId: number; kind: WindowKind; projectId: string | null; bounds: Bounds | null }) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  /** Bounds of every open project window, for saving at quit. */
  snapshot(): { projectId: string; bounds: Bounds }[] {
    return [...this.entries.values()]
      .filter((e) => e.projectId && !e.win.isDestroyed())
      .map((e) => ({ projectId: e.projectId!, bounds: e.win.getBounds() }));
  }

  private create(request: WindowRequest): ManagedWindow {
    const win = this.factory(request);
    const id = win.id;
    this.entries.set(id, { kind: request.kind, projectId: request.projectId, win });
    this.focusOrder.push(id);
    let lastBounds: Bounds | null = null;
    win.on('focus', () => {
      this.focusOrder = [...this.focusOrder.filter((w) => w !== id), id];
    });
    win.on('close', () => {
      try {
        lastBounds = win.getBounds();
      } catch {
        // window already gone
      }
    });
    win.on('closed', () => {
      const entry = this.entries.get(id);
      this.entries.delete(id);
      this.focusOrder = this.focusOrder.filter((w) => w !== id);
      if (entry) for (const l of this.closedListeners) l({ windowId: id, kind: entry.kind, projectId: entry.projectId, bounds: lastBounds });
    });
    return win;
  }

  private reveal(win: ManagedWindow): void {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
