import "./custom.css";
import { memo, useEffect, useRef } from "react";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Button } from "react-bootstrap";
import { getNodeTemplate } from "../../../shared/registry";
import { PersistedResizer } from "./resizer";
import MarkdownBody from "./markdown_body";
import { KindIcon } from "./kind_icon";
import { useDesigner } from "../designer/store";
import type { FlowNode } from "../designer/convert";

/**
 * The one component every node renders with. The kind shows as a corner icon and a border colour, the template
 * sets the layout, and the sections say which parts appear. All four handles can start or end an edge, so they are
 * all `source` handles and the canvas runs in loose connection mode.
 */
function FlowNodeView({ id, data, selected }: NodeProps<FlowNode>) {
  const openFlow = useDesigner((s) => s.openFlow);
  const { kind, template, sections, fields, link } = data;
  const def = getNodeTemplate(template);
  // A linked node opens the other file's root flow; a local subflow opens its own child flow.
  const flowId = link ? link.flowId : typeof fields.flowId === 'string' ? fields.flowId : null;
  const bodyClass = template === 'compact' ? 'node-label nowheel' : 'card-body nowheel';
  const target = sections.subflow ? flowId : null;

  // Double-clicking a subflow node opens it. The listener is native and stops the event here, so the canvas
  // below does not also zoom in on the double-click.
  const nodeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = nodeRef.current;
    if (!el || !target) return;
    const onDoubleClick = (event: MouseEvent) => {
      event.stopPropagation();
      void openFlow(target);
    };
    el.addEventListener('dblclick', onDoubleClick);
    return () => el.removeEventListener('dblclick', onDoubleClick);
  }, [target, openFlow]);

  return (
    <>
      <PersistedResizer nodeId={id} selected={selected} minWidth={def?.minWidth ?? 100} minHeight={def?.minHeight ?? 40} />
      <div ref={nodeRef} className={`source-node template-${template}${sections.subflow ? ' has-subflow' : ''}`} data-kind={kind} title={target ? 'Double-click to open' : undefined}>
        <KindIcon kind={kind} className="kind-icon" />
        {sections.subflow && (
          <i
            className={`subflow-icon bi ${link ? 'bi-link-45deg' : 'bi-diagram-3'}`}
            role="img"
            aria-label={link ? 'Subflow in a linked file' : 'Subflow'}
            data-testid="subflow-icon"
          ></i>
        )}
        {sections.header && (
          <div className="card-title" role="heading" aria-level={1}>
            {String(fields.title ?? '')}
          </div>
        )}
        {sections.body && (
          <div className={bodyClass}>
            <MarkdownBody text={String(fields.body ?? '')} />
          </div>
        )}
        {sections.subflow && (
          <div className="card-footer">
            <Button variant="secondary" size="sm" className="nodrag" disabled={!flowId} onClick={() => {
                if (flowId) void openFlow(flowId);
              }}>
              <i className="bi bi-box-arrow-in-down-right"></i> Open
            </Button>
            {link && (
              <span
                className={`node-link-badge${link.error ? ' broken' : ''}`}
                data-testid="node-link"
                title={link.error ? `${link.error}\n${link.absolutePath}` : `Linked file: ${link.absolutePath}`}
              >
                <i className={`bi ${link.error ? 'bi-exclamation-triangle' : 'bi-link-45deg'}`}></i> {fileName(link.path)}
              </span>
            )}
          </div>
        )}
        <Handle type="source" position={Position.Top} id="t" />
        <Handle type="source" position={Position.Right} id="r" />
        <Handle type="source" position={Position.Bottom} id="b" />
        <Handle type="source" position={Position.Left} id="l" />
      </div>
    </>
  );
}

function fileName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export default memo(FlowNodeView);
