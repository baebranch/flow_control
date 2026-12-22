// Starts/stops the MCP HTTP server to match settings and reports status.
import { EventEmitter } from 'node:events';
import type { McpStatus } from '../../shared/types';
import { startMcpHttpServer, type GuardOptions, type McpHttpServer } from './http';
import { createMcpServer, SERVER_NAME, type McpContext } from './tools';

export interface McpConfig {
  enabled: boolean;
  port: number;
  authEnabled: boolean;
  token: string | null;
  allowedOrigins: string[];
}

export class McpController {
  private server: McpHttpServer | null = null;
  private config: McpConfig;
  private error: string | null = null;
  private pending: Promise<void> = Promise.resolve();
  private readonly emitter = new EventEmitter();

  constructor(
    private readonly ctx: McpContext,
    private readonly version: string,
    initial: McpConfig,
  ) {
    this.config = initial;
  }

  onStatus(listener: (status: McpStatus) => void): () => void {
    this.emitter.on('status', listener);
    return () => this.emitter.off('status', listener);
  }

  status(): McpStatus {
    const port = this.server?.port ?? this.config.port;
    return {
      enabled: this.config.enabled,
      running: this.server !== null,
      port,
      url: `http://127.0.0.1:${port}/mcp`,
      authEnabled: this.config.authEnabled,
      error: this.error,
    };
  }

  /** Applies a new config; restarts the listener only when enabled/port change. Calls are serialized. */
  apply(config: McpConfig): Promise<void> {
    this.pending = this.pending.then(() => this.applyNow(config));
    return this.pending;
  }

  stop(): Promise<void> {
    return this.apply({ ...this.config, enabled: false });
  }

  /** Snippet for a client's mcp.json. */
  clientConfig(): string {
    const entry: Record<string, unknown> = { url: this.status().url };
    if (this.config.authEnabled && this.config.token) entry.headers = { Authorization: `Bearer ${this.config.token}` };
    return JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2);
  }

  private guard(): GuardOptions {
    return { authEnabled: this.config.authEnabled, token: this.config.token, allowedOrigins: this.config.allowedOrigins };
  }

  private async applyNow(config: McpConfig): Promise<void> {
    const restart = config.enabled !== this.config.enabled || config.port !== this.config.port || (config.enabled && !this.server);
    this.config = config;
    if (!restart) {
      this.emit();
      return;
    }
    if (this.server) {
      await this.server.close();
      this.server = null;
    }
    this.error = null;
    if (config.enabled) {
      try {
        this.server = await startMcpHttpServer({
          port: config.port,
          createServer: () => createMcpServer(this.ctx, this.version),
          guard: () => this.guard(),
        });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        this.error = code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Choose another port in Settings.` : (err as Error).message;
      }
    }
    this.emit();
  }

  private emit(): void {
    this.emitter.emit('status', this.status());
  }
}
