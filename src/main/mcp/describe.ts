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
    const label = mermaidText(nodeLabel(n.data) || n.kind);
    const id = alias.get(n.id);
    if (n.link) return `${id}[["${label} (linked: ${mermaidText(n.link.path)})"]]`;
    if (n.sections.subflow) return `${id}[["${label} (subflow)"]]`;
    switch (n.kind) {
      case 'decision':
        return `${id}{"${label}"}`;
      case 'input':
        return `${id}[/"${label}"/]`;
      case 'output':
        return `${id}[\\"${label}"\\]`;
      case 'resource':
        return `${id}[("${label}")]`;
      case 'start':
      case 'stop':
        return `${id}(["${label}"])`;
      default:
        return `${id}["${label}"]`;
    }
  };
  const emit = (parent: string | null, indent: string) => {
    for (const n of children.get(parent) ?? []) {
      if (children.has(n.id)) {
        lines.push(`${indent}subgraph ${alias.get(n.id)}_group["${mermaidText(nodeLabel(n.data) || n.kind)}"]`);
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
    return n ? nodeLabel(n.data) || n.kind : id;
  };
  const lines = [`Flow "${flow.name}" (${flow.id}): ${nodes.length} nodes, ${edges.length} edges.`];
  if (flow.description) lines.push(flow.description);
  for (const n of nodes) {
    const parts = [`- [${n.kind}] ${name(n.id)} (id ${n.id})`];
    if (n.parentId) parts.push(`inside "${name(n.parentId)}"`);
    if (n.link) parts.push(n.link.flowId ? `opens flow ${n.link.flowId} in ${n.link.path}` : `linked file ${n.link.path} cannot be opened: ${n.link.error ?? 'unknown error'}`);
    else if (n.sections.subflow && typeof n.data.flowId === 'string') parts.push(`opens flow ${n.data.flowId}`);
    const body = typeof n.data.body === 'string' && n.data.body.trim() ? `: ${n.data.body.trim().replace(/\s+/g, ' ').slice(0, 200)}` : '';
    lines.push(parts.join(', ') + body);
    for (const e of edges.filter((e) => e.source === n.id)) {
      const arrow = { none: '--', forward: '->', backward: '<-', both: '<->' }[e.direction];
      lines.push(`    ${arrow} ${name(e.target)}${e.label ? ` [${e.label}]` : ''} (edge ${e.id})`);
    }
  }
  return lines.join('\n');
}
