// Compares the spec's references with the code. Reads the code; never writes spec content.
//   - a ref that points at something that no longer exists is an error
//   - an operation, route or tool that no feature claims (and that is not on the ignore list) is an error
import fs from 'node:fs';
import path from 'node:path';
import type { Spec } from './model.ts';

type Claims = { gql: Set<string>; rest: Set<string>; mcp: Set<string>; doc: Set<string>; file: Set<string> };

/** Names of every Query and Mutation field in .gql files. Skips descriptions and comments. */
export function gqlOperations(source: string): string[] {
  const clean = source.replace(/"""[\s\S]*?"""/g, '').replace(/#[^\n]*/g, '');
  const names: string[] = [];
  const header = /\b(?:extend\s+)?type\s+(?:Query|Mutation)\s*\{/g;
  for (let m = header.exec(clean); m; m = header.exec(clean)) {
    // The body runs to the matching closing brace.
    let depth = 1;
    let end = header.lastIndex;
    for (; end < clean.length && depth > 0; end++) {
      if (clean[end] === '{') depth++;
      else if (clean[end] === '}') depth--;
    }
    // A field starts a line outside any argument list. Arguments may span lines.
    let parens = 0;
    for (const line of clean.slice(header.lastIndex, end - 1).split('\n')) {
      if (parens === 0) {
        const field = /^\s*([A-Za-z_]\w*)\s*[(:]/.exec(line);
        if (field) names.push(field[1]);
      }
      for (const ch of line) {
        if (ch === '(') parens++;
        else if (ch === ')') parens--;
      }
    }
    header.lastIndex = end;
  }
  return [...new Set(names)].sort();
}

/** Route rows like "| POST | `/api/agui/run` | ..." as "POST /api/agui/run". */
export function restRoutes(markdown: string): string[] {
  const routes = [...markdown.matchAll(/^\|\s*(GET|POST|PUT|PATCH|DELETE)\s*\|\s*`([^`]+)`/gm)].map((m) => `${m[1]} ${m[2]}`);
  return [...new Set(routes)].sort();
}

/** MCP tool names registered with name="a.b.c". */
export function mcpTools(source: string): string[] {
  return [...new Set([...source.matchAll(/\bname\s*=\s*"([a-z_]+(?:\.[a-z_]+)+)"/g)].map((m) => m[1]))].sort();
}

function readAll(root: string, entries: string[], ext: string | null): string {
  const parts: string[] = [];
  for (const entry of entries) {
    const target = path.resolve(root, entry);
    if (!fs.existsSync(target)) throw new Error(`Drift check: ${entry} does not exist (looked in ${root}).`);
    if (fs.statSync(target).isDirectory()) {
      for (const f of fs.readdirSync(target).sort()) if (!ext || f.endsWith(ext)) parts.push(fs.readFileSync(path.join(target, f), 'utf8'));
    } else {
      parts.push(fs.readFileSync(target, 'utf8'));
    }
  }
  return parts.join('\n');
}

export function checkDrift(spec: Spec): string[] {
  const { config } = spec;
  const root = path.resolve(spec.dir, config.refs.root);
  const out: string[] = [];

  const actual = {
    gql: gqlOperations(readAll(root, config.refs.gql, '.gql')),
    rest: restRoutes(readAll(root, config.refs.rest, null)),
    mcp: mcpTools(readAll(root, config.refs.mcp, null)),
  };

  const claims: Claims = { gql: new Set(), rest: new Set(), mcp: new Set(), doc: new Set(), file: new Set() };
  for (const g of spec.groups) {
    for (const f of g.features) {
      for (const ref of f.refs) {
        const at = ref.indexOf(':');
        const ns = ref.slice(0, at) as keyof Claims | 'cmd';
        const value = ref.slice(at + 1);
        if (ns === 'cmd') continue;
        const known = ns in claims ? claims[ns as keyof Claims] : null;
        if (!known) continue; // an invalid namespace is reported by lint
        known.add(value);
        if ((ns === 'gql' || ns === 'rest' || ns === 'mcp') && !actual[ns].includes(value)) {
          out.push(`${g.id}.${f.id}: ${ref} does not exist in the code any more`);
        }
        if ((ns === 'doc' || ns === 'file') && !fs.existsSync(path.resolve(root, value))) {
          out.push(`${g.id}.${f.id}: ${ref} does not exist`);
        }
      }
    }
  }

  for (const ns of ['gql', 'rest', 'mcp'] as const) {
    const ignored = new Map(config.ignore[ns].map((i) => [i.name, i.reason]));
    for (const name of actual[ns]) {
      if (!claims[ns].has(name) && !ignored.has(name)) out.push(`${ns}:${name} exists in the code but no feature describes it. Add it to a feature's refs, or to ignore.${ns} with a reason.`);
    }
    for (const name of ignored.keys()) {
      if (!actual[ns].includes(name)) out.push(`ignore.${ns} lists ${name}, which no longer exists in the code. Remove it.`);
      else if (claims[ns].has(name)) out.push(`ignore.${ns} lists ${name}, but a feature already describes it. Remove it from the ignore list.`);
    }
  }
  return out;
}
