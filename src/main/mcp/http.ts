// MCP over HTTP on 127.0.0.1: Streamable HTTP at /mcp and the legacy HTTP+SSE transport at /sse + /messages.
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

export interface GuardOptions {
  authEnabled: boolean;
  token: string | null;
  allowedOrigins: readonly string[];
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function hostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? null : value.slice(0, end + 1);
  }
  return value.split(':')[0];
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Decides whether a request may reach MCP. Host/Origin checks are always on:
 * they stop browser pages (DNS rebinding, cross-site fetch) from using the server.
 * Desktop MCP clients send no Origin header.
 */
export function checkRequest(
  headers: { host?: string; origin?: string; authorization?: string },
  options: GuardOptions,
): { ok: true } | { ok: false; status: 401 | 403; message: string } {
  const host = hostname(headers.host);
  if (!host || !LOOPBACK_HOSTS.has(host)) return { ok: false, status: 403, message: 'Forbidden: Host must be 127.0.0.1 or localhost.' };
  const origin = headers.origin;
  if (origin !== undefined && !options.allowedOrigins.includes(origin)) {
    return { ok: false, status: 403, message: 'Forbidden: browser origins are not allowed.' };
  }
  if (options.authEnabled) {
    const auth = headers.authorization ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(auth);
    if (!options.token || !match || !safeEqual(match[1].trim(), options.token)) {
      return { ok: false, status: 401, message: 'Unauthorized: missing or invalid bearer token.' };
    }
  }
  return { ok: true };
}

export interface McpHttpServer {
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export interface StartOptions {
  port: number;
  /** Builds a new MCP server per client session. */
  createServer: () => McpServer;
  /** Read on every request so settings changes apply without a restart. */
  guard: () => GuardOptions;
  host?: string;
}

export function createMcpApp(options: Pick<StartOptions, 'createServer' | 'guard'>) {
  const streamable = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();
  const sse = new Map<string, { transport: SSEServerTransport; server: McpServer }>();

  const app = express();
  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    const verdict = checkRequest(
      { host: req.headers.host, origin: req.headers.origin, authorization: req.headers.authorization },
      options.guard(),
    );
    if (!verdict.ok) {
      if (verdict.status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="flow-control"');
      res.status(verdict.status).json({ jsonrpc: '2.0', error: { code: -32001, message: verdict.message }, id: null });
      return;
    }
    next();
  });

  app.use(express.json({ limit: '4mb' }));

  const rpcError = (res: Response, status: number, message: string) =>
    res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });

  // --- Streamable HTTP ---
  app.post('/mcp', async (req, res) => {
    const sessionId = req.header('mcp-session-id');
    const existing = sessionId ? streamable.get(sessionId) : undefined;
    if (existing) {
      await existing.transport.handleRequest(req, res, req.body);
      return;
    }
    if (sessionId) return void rpcError(res, 404, 'Unknown MCP session.');
    if (!isInitializeRequest(req.body)) return void rpcError(res, 400, 'Expected an initialize request.');

    const server = options.createServer();
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        streamable.set(id, { transport, server });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) streamable.delete(transport.sessionId);
      void server.close();
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const sessionRequest = async (req: Request, res: Response) => {
    const sessionId = req.header('mcp-session-id');
    const existing = sessionId ? streamable.get(sessionId) : undefined;
    if (!existing) return void rpcError(res, sessionId ? 404 : 400, 'Missing or unknown MCP session.');
    await existing.transport.handleRequest(req, res);
  };
  app.get('/mcp', sessionRequest);
  app.delete('/mcp', sessionRequest);

  // --- Legacy HTTP+SSE (deprecated in the spec, kept for older clients) ---
  app.get('/sse', async (_req, res) => {
    const transport = new SSEServerTransport('/messages', res);
    const server = options.createServer();
    sse.set(transport.sessionId, { transport, server });
    res.on('close', () => {
      sse.delete(transport.sessionId);
      void server.close();
    });
    await server.connect(transport);
  });

  app.post('/messages', async (req, res) => {
    const sessionId = String(req.query.sessionId ?? '');
    const entry = sse.get(sessionId);
    if (!entry) return void rpcError(res, 404, 'Unknown SSE session.');
    await entry.transport.handlePostMessage(req, res, req.body);
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, name: 'flow-control' });
  });

  const closeSessions = async () => {
    const all = [...streamable.values(), ...sse.values()];
    streamable.clear();
    sse.clear();
    await Promise.allSettled(all.map(async ({ transport, server }) => {
      await transport.close();
      await server.close();
    }));
  };

  return { app, closeSessions, sessionCount: () => streamable.size + sse.size };
}

/** Starts the server. Rejects with code EADDRINUSE if the port is taken (no silent fallback). */
export function startMcpHttpServer(options: StartOptions): Promise<McpHttpServer> {
  const host = options.host ?? '127.0.0.1';
  const { app, closeSessions } = createMcpApp(options);
  const server = http.createServer(app);
  return new Promise((resolvePromise, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const port = (server.address() as AddressInfo).port;
      resolvePromise({
        port,
        url: `http://${host}:${port}/mcp`,
        close: async () => {
          await closeSessions();
          server.closeAllConnections();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port, host);
  });
}
