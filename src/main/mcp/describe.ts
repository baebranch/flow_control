// Cheap-to-read renderings of a flow for language models.
import { nodeLabel } from '../../shared/registry';
import type { FlowContents, NodeRecord } from '../../shared/types';

function mermaidText(text: string): string {
  return text.replace(/"/g, '#quot;').replace(/\r?\n/g, ' ').slice(0, 120) || ' ';
}

/** Mermaid flowchart. Node ids are short aliases; a comment line maps them back to real ids. */
export function toMermaid({ flow, nodes, edges }: FlowContents): string {
  const alias = new Map<string, string>();
  nodes.forEach((n, i) => alias.set(n.id, `n${i + 1}`));
  const children = new Map<string | null, NodeRecord[]>();
  for (const n of nodes) {
    const key = n.parentId && alias.has(n.parentId) ? n.parentId : null;
    children.set(key, [...(children.get(key) ?? []), n]);
  }

  const lines = [`%% flow: ${mermaidText(flow.name)} (${flow.id})`, 'flowchart TD'];
  const shape = (n: NodeRecord) => {
    const label = mermaidText(nodeLabel(n.type, n.data) || n.type);
    if (n.type === 'subflow') return `${alias.get(n.id)}[["${label} (subflow)"]]`;
    if (n.type === 'input') return `${alias.get(n.id)}(["${label}"])`;
    if (n.type === 'output') return `${alias.get(n.id)}(["${label}"])`;
    return `${alias.get(n.id)}["${label}"]`;
  };
  const emit = (parent: string | null, indent: string) => {
    for (const n of children.get(parent) ?? []) {
      if (children.has(n.id)) {
        lines.push(`${indent}subgraph ${alias.get(n.id)}_group["${mermaidText(nodeLabel(n.type, n.data) || n.type)}"]`);
        lines.push(`${indent}  ${shape(n)}`);
        emit(n.id, `${indent}  `);
        lines.push(`${indent}end`);
      } else {
        lines.push(`${indent}${shape(n)}`);
      }
    }
  };
  emit(null, '  ');
  for (const e of edges) {
    const s = alias.get(e.source);
    const t = alias.get(e.target);
    if (!s || !t) continue;
    // Mermaid draws what the canvas shows. It has no one-sided "<--", so an arrow at the source is written target --> source.
    const [from, to] = e.direction === 'backward' ? [t, s] : [s, t];
    const link = e.direction === 'none' ? '---' : e.direction === 'both' ? '<-->' : '-->';
    lines.push(e.label ? `  ${from} ${link}|"${mermaidText(e.label)}"| ${to}` : `  ${from} ${link} ${to}`);
  }
  if (nodes.length > 0) lines.push(`%% ids: ${nodes.map((n) => `${alias.get(n.id)}=${n.id}`).join(' ')}`);
  return lines.join('\n');
}

/** Plain outline: one line per node with its outgoing edges. */
export function toOutline({ flow, nodes, edges }: FlowContents): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string) => {
    const n = byId.get(id);
    return n ? nodeLabel(n.type, n.data) || n.type : id;
  };
  const lines = [`Flow "${flow.name}" (${flow.id}): ${nodes.length} nodes, ${edges.length} edges.`];
  if (flow.description) lines.push(flow.description);
  for (const n of nodes) {
    const parts = [`- [${n.type}] ${name(n.id)} (id ${n.id})`];
    if (n.parentId) parts.push(`inside "${name(n.parentId)}"`);
    if (n.type === 'subflow' && typeof n.data.flowId === 'string') parts.push(`opens flow ${n.data.flowId}`);
    const body = typeof n.data.body === 'string' && n.data.body.trim() ? `: ${n.data.body.trim().replace(/\s+/g, ' ').slice(0, 200)}` : '';
    lines.push(parts.join(', ') + body);
    for (const e of edges.filter((e) => e.source === n.id)) {
      const arrow = { none: '--', forward: '->', backward: '<-', both: '<->' }[e.direction];
      lines.push(`    ${arrow} ${name(e.target)}${e.label ? ` [${e.label}]` : ''} (edge ${e.id})`);
    }
  }
  return lines.join('\n');
}
