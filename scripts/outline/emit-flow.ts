// Writes a graph as a Flow Control project file. The file is rebuilt from nothing every time.
import fs from 'node:fs';
import path from 'node:path';
import { Database } from '../../src/main/db/database.ts';
import { FlowService } from '../../src/main/service/flow-service.ts';
import type { Graph } from './graph.ts';
import type { Spec } from './model.ts';

const HANDLES = { TB: { source: 'b', target: 't' }, LR: { source: 'r', target: 'l' } } as const;
const EDGE_TYPE = 'smoothstep';

export function emitFlowFile(spec: Spec, graph: Graph, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${file}${suffix}`, { force: true });

  const db = new Database(file);
  try {
    const service = FlowService.initialize(db, { name: spec.config.product.name, description: spec.config.product.summary });
    // Flow ids are chosen by Flow Control, so flows are found through the node that owns them.
    const flowIds = new Map<string, string>([['map', service.getRootFlow().id]]);

    for (const flow of graph.flows) {
      const flowId = flowIds.get(flow.key);
      if (!flowId) throw new Error(`No flow was created for ${flow.key}; its parent node did not open one.`);
      for (const n of flow.nodes) {
        const created = service.createNode(
          {
            id: n.id,
            flowId,
            kind: n.kind,
            template: n.template,
            sections: n.sections,
            data: n.title === null ? { body: n.body } : { title: n.title, body: n.body },
            x: n.x,
            y: n.y,
            width: n.width,
            height: n.height,
          },
          'connector',
        );
        if (n.opens) flowIds.set(n.opens, String(created.data.flowId));
      }
      const handles = HANDLES[flow.direction];
      for (const e of flow.edges) {
        service.createEdge(
          { id: e.id, flowId, source: e.source, target: e.target, label: e.label, type: EDGE_TYPE, direction: 'forward', sourceHandle: handles.source, targetHandle: handles.target },
          'connector',
        );
      }
    }
    // A generated file starts with no undo history.
    db.exec('DELETE FROM activity');
  } finally {
    db.close();
  }
}
