import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '../../src/main/db/database';
import { FlowService } from '../../src/main/service/flow-service';
import { checkDrift, gqlOperations, mcpTools, restRoutes } from '../../scripts/outline/drift.ts';
import { emitDocs } from '../../scripts/outline/emit-docs.ts';
import { emitFlowFile } from '../../scripts/outline/emit-flow.ts';
import { buildGraph, graphHash } from '../../scripts/outline/graph.ts';
import { lintSpec } from '../../scripts/outline/lint.ts';
import { loadSpec, SpecError } from '../../scripts/outline/load.ts';
import type { Spec } from '../../scripts/outline/model.ts';

const CONFIG = `
product: { id: demo, name: Demo, summary: A demo product. }
surfaces: [{ id: web, name: Web }, { id: app, name: App }]
limits: { groups: 3, features: 3, steps: 6, label: 80 }
layout: { map: LR, group: TB, feature: TB }
refs: { root: repo, gql: [schema], rest: [routes.md], mcp: [tools.py] }
ignore: { gql: [], rest: [], mcp: [] }
output: { flow: out/demo.flow, docs: docs }
`;

const GROUP_A = `
group:
  id: shop
  name: Shop
  summary: Buying things.
  order: 10
  features:
    - id: buy
      name: Buy something
      summary: A person buys an item.
      status: built
      surfaces: [web, app]
      refs: ["gql:buy", "rest:GET /health", "mcp:shop.buy"]
      steps:
        - { id: start, type: trigger, text: "Person picks an item" }
        - { id: stock, type: check, text: "Is it in stock?", yes: pay, no: sorry }
        - { id: pay, type: do, text: "Take payment", to: thanks }
        - { id: sorry, type: result, text: "Say it is sold out", to: done }
        - { id: thanks, type: result, text: "Show a receipt" }
        - { id: done, type: end, text: "Finished" }
    - id: refund
      name: Refund
      summary: Not built yet.
      status: planned
      surfaces: [web]
      steps:
        - { id: asked, type: trigger, text: "Person asks for a refund" }
        - { id: done, type: end, text: "Finished" }
  links:
    - { from: shop.buy, to: shop.refund, label: Later }
    - { from: shop.buy, to: help.ask }
`;

const GROUP_B = `
group:
  id: help
  name: Help
  summary: Getting help.
  order: 20
  features:
    - id: ask
      name: Ask for help
      summary: A person asks a question.
      status: planned
      surfaces: [web]
      steps:
        - { id: asked, type: trigger, text: "Person asks" }
        - { id: kind, type: check, text: "What kind?", branches: { Billing: bill, Other: other } }
        - { id: bill, type: result, text: "Route to billing", to: done }
        - { id: other, type: result, text: "Route to general help" }
        - { id: done, type: end, text: "Finished" }
`;

let root: string;
let dir: string;

function writeSpec(target: string, groups: Record<string, string> = { '10-shop.yaml': GROUP_A, '20-help.yaml': GROUP_B }): void {
  fs.mkdirSync(path.join(target, 'groups'), { recursive: true });
  fs.writeFileSync(path.join(target, 'outline.config.yaml'), CONFIG);
  for (const [name, text] of Object.entries(groups)) fs.writeFileSync(path.join(target, 'groups', name), text);
  const repo = path.join(target, 'repo');
  fs.mkdirSync(path.join(repo, 'schema'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'schema', 'shop.gql'), 'type Query {\n  "Describes buy"\n  buy(id: Int!): Item\n}\n');
  fs.writeFileSync(path.join(repo, 'routes.md'), '| Method | Path |\n| --- | --- |\n| GET | `/health` | monitor |\n');
  fs.writeFileSync(path.join(repo, 'tools.py'), '@tool(name="shop.buy", description="x")\n');
}

function clone(spec: Spec): Spec {
  return structuredClone(spec);
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'outline-'));
  dir = path.join(root, 'spec');
  writeSpec(dir);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('outline spec', () => {
  it('loads and passes lint', () => {
    const spec = loadSpec(dir);
    expect(spec.groups.map((g) => g.id)).toEqual(['shop', 'help']);
    expect(lintSpec(spec)).toEqual([]);
  });

  it('orders groups by their number, not by file name', () => {
    const swapped = path.join(root, 'swapped');
    writeSpec(swapped, { '10-shop.yaml': GROUP_A.replace('order: 10', 'order: 30'), '20-help.yaml': GROUP_B });
    expect(loadSpec(swapped).groups.map((g) => g.id)).toEqual(['help', 'shop']);
  });

  it('reports every schema problem at once', () => {
    const bad = path.join(root, 'bad');
    writeSpec(bad, { '10-shop.yaml': GROUP_A.replace('status: built', 'status: finished').replace('id: buy', 'id: Buy It') });
    try {
      loadSpec(bad);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SpecError);
      expect((err as SpecError).problems.length).toBe(2);
    }
  });
});

describe('outline lint', () => {
  const base = () => clone(loadSpec(dir));
  const problems = (mutate: (s: Spec) => void) => {
    const spec = base();
    mutate(spec);
    return lintSpec(spec);
  };

  it('rejects a step that points nowhere', () => {
    expect(problems((s) => (s.groups[0].features[0].steps[1].yes = 'ghost'))).toContainEqual(expect.stringContaining('unknown step "ghost"'));
  });

  it('rejects a step nobody can reach', () => {
    const out = problems((s) => s.groups[0].features[0].steps.splice(4, 0, { id: 'island', type: 'do', text: 'Never reached', to: 'done' }));
    expect(out).toContainEqual(expect.stringContaining('step "island" cannot be reached'));
  });

  it('rejects a loop that can never finish', () => {
    const out = problems((s) => {
      const steps = s.groups[0].features[0].steps;
      steps[2].to = 'pay';
    });
    expect(out.join('\n')).toContain('can never reach an end step');
  });

  it('requires questions to be written as questions with two answers', () => {
    const out = problems((s) => {
      const q = s.groups[0].features[0].steps[1];
      q.text = 'Check stock';
      delete q.no;
    });
    expect(out.join('\n')).toContain('must be written as a question');
    expect(out.join('\n')).toContain('needs both yes and no');
  });

  it('requires exactly one trigger, first, and an end', () => {
    const out = problems((s) => {
      s.groups[0].features[0].steps[0].type = 'do';
    });
    expect(out.join('\n')).toContain('exactly one trigger');
  });

  it('enforces the size limits', () => {
    const out = problems((s) => {
      const f = s.groups[0].features[0];
      for (let i = 0; i < 4; i++) f.steps.push({ id: `extra${i}`, type: 'do', text: 'More', to: 'done' });
    });
    expect(out.join('\n')).toContain('the limit is 6');
  });

  it('ties claims to evidence: built needs refs, planned cannot claim code', () => {
    const out = problems((s) => {
      s.groups[0].features[0].refs = [];
      s.groups[1].features[0].refs = ['gql:buy'];
    });
    expect(out.join('\n')).toContain('need at least one ref');
    expect(out.join('\n')).toContain('planned feature cannot claim code operations');
  });

  it('checks that links start and end at real features', () => {
    const out = problems((s) => s.groups[0].links.push({ from: 'shop.buy', to: 'nowhere.none' }));
    expect(out.join('\n')).toContain('unknown feature "nowhere.none"');
  });
});

describe('outline build', () => {
  it('gives the same graph every time', () => {
    const a = graphHash(buildGraph(loadSpec(dir)));
    const b = graphHash(buildGraph(loadSpec(dir)));
    expect(a).toBe(b);
  });

  it('changes the graph hash when the spec changes', () => {
    const spec = loadSpec(dir);
    const before = graphHash(buildGraph(spec));
    spec.groups[0].features[0].steps[2].text = 'Take payment by card';
    expect(graphHash(buildGraph(spec))).not.toBe(before);
  });

  it('builds map, group and feature flows with path ids and a fixed edge order', () => {
    const graph = buildGraph(loadSpec(dir));
    expect(graph.flows.map((f) => f.key)).toEqual([
      'map',
      'group:shop',
      'feature:shop.buy',
      'feature:shop.refund',
      'group:help',
      'feature:help.ask',
    ]);
    const map = graph.flows[0];
    expect(map.edges).toEqual([{ id: 'shop>help', source: 'shop', target: 'help', label: null }]);
    const buy = graph.flows[2];
    expect(buy.nodes.map((n) => n.id)).toEqual(['shop.buy.start', 'shop.buy.stock', 'shop.buy.pay', 'shop.buy.sorry', 'shop.buy.thanks', 'shop.buy.done']);
    expect(buy.nodes.map((n) => n.kind)).toEqual(['start', 'decision', 'process', 'output', 'output', 'stop']);
    expect(buy.edges.map((e) => `${e.source.split('.').pop()}>${e.target.split('.').pop()}:${e.label ?? ''}`)).toEqual([
      'start>stock:',
      'stock>pay:Yes',
      'stock>sorry:No',
      'pay>thanks:',
      'sorry>done:',
      'thanks>done:',
    ]);
    expect(graph.flows[1].nodes.map((n) => n.title)).toEqual(['Buy something', '[planned] Refund']);
  });

  it('writes the same project twice, apart from ids and times that Flow Control chooses', () => {
    const spec = loadSpec(dir);
    const graph = buildGraph(spec);
    const read = (file: string) => {
      emitFlowFile(spec, graph, file);
      const db = new Database(file);
      const service = new FlowService(db);
      const flows = service.listFlows();
      const byId = new Map(flows.map((f) => [f.id, f.name]));
      const out = flows.map((f) => {
        const c = service.getFlow(f.id);
        return {
          name: f.name,
          parent: f.parentNodeId,
          nodes: c.nodes.map((n) => [n.id, n.kind, n.template, n.data.title ?? null, n.data.body, n.x, n.y, n.width, n.height, n.data.flowId ? byId.get(String(n.data.flowId)) : null]).sort(),
          edges: c.edges.map((e) => [e.id, e.source, e.target, e.label, e.direction, e.sourceHandle, e.targetHandle]).sort(),
        };
      });
      const history = service.getHistoryState().canUndo;
      db.close();
      return { out, history };
    };
    const first = read(path.join(root, 'one.flow'));
    const second = read(path.join(root, 'two.flow'));
    expect(first.out).toEqual(second.out);
    expect(first.history).toBe(false);
    expect(first.out.reduce((n, f) => n + f.nodes.length, 0)).toBe(2 + 2 + 6 + 2 + 1 + 5);
  });

  it('replaces an existing file rather than adding to it', () => {
    const spec = loadSpec(dir);
    const graph = buildGraph(spec);
    const file = path.join(root, 'again.flow');
    emitFlowFile(spec, graph, file);
    emitFlowFile(spec, graph, file);
    const db = new Database(file);
    expect(new FlowService(db).listFlows()).toHaveLength(graph.flows.length);
    db.close();
  });

  it('writes identical docs every time and removes only stale generated pages', () => {
    const spec = loadSpec(dir);
    const graph = buildGraph(spec);
    const docs = path.join(root, 'docs');
    emitDocs(spec, graph, docs);
    const first = Object.fromEntries(fs.readdirSync(docs).map((f) => [f, fs.readFileSync(path.join(docs, f), 'utf8')]));
    fs.writeFileSync(path.join(docs, 'old-group.md'), `${first['README.md'].split('\n')[0]}\nstale`);
    fs.writeFileSync(path.join(docs, 'notes.md'), 'hand written');
    emitDocs(spec, graph, docs);
    const second = Object.fromEntries(fs.readdirSync(docs).map((f) => [f, fs.readFileSync(path.join(docs, f), 'utf8')]));
    expect(Object.keys(second).sort()).toEqual(['README.md', 'help.md', 'notes.md', 'shop.md']);
    expect(second['shop.md']).toBe(first['shop.md']);
    expect(first['shop.md']).toContain('```mermaid');
  });
});

describe('outline drift check', () => {
  it('reads operations, routes and tools from the code', () => {
    const gql = `
      """ Query docs: Not an operation: nope """
      type Query {
        # comment: ignored
        a(x: Int,
          y: Int): Int
        b: String
      }
      extend type Mutation { c(z: Int): Int }
      type Thing { notAnOperation: Int }
    `;
    expect(gqlOperations(gql)).toEqual(['a', 'b', 'c']);
    expect(restRoutes('| GET | `/x` | a |\n| POST | `/y/{id}` | b |\n| `GET /old` | n/a |')).toEqual(['GET /x', 'POST /y/{id}']);
    expect(mcpTools('@t(name="a.b_c")\n@t(name="plain")')).toEqual(['a.b_c']);
  });

  it('passes when the spec and the code agree', () => {
    expect(checkDrift(loadSpec(dir))).toEqual([]);
  });

  it('flags undescribed code, missing code, and stale ignores', () => {
    const drifted = path.join(root, 'drifted');
    writeSpec(drifted);
    const spec = loadSpec(drifted);
    fs.appendFileSync(path.join(drifted, 'repo', 'schema', 'shop.gql'), 'extend type Mutation {\n  sell: Int\n}\n');
    spec.groups[0].features[0].refs.push('gql:vanished', 'doc:nothing.md');
    spec.config.ignore.mcp.push({ name: 'gone.tool', reason: 'old' });
    const out = checkDrift(spec).join('\n');
    expect(out).toContain('gql:sell exists in the code but no feature describes it');
    expect(out).toContain('gql:vanished does not exist in the code');
    expect(out).toContain('doc:nothing.md does not exist');
    expect(out).toContain('ignore.mcp lists gone.tool');
  });
});
