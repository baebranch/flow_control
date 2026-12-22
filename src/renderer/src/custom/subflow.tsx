import "./custom.css";
import { memo } from "react";
import { Button } from "react-bootstrap";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { PersistedResizer } from "./resizer";
import MarkdownBody from "./markdown_body";
import { useDesigner } from "../designer/store";
import type { FlowNode } from "../designer/convert";


function SubFlowNode({ id, data, selected }: NodeProps<FlowNode>) {
  const openFlow = useDesigner((s) => s.openFlow);
  const flowId = typeof data.flowId === 'string' ? data.flowId : null;

  return (
    <>
      <PersistedResizer nodeId={id} selected={selected} minWidth={100} minHeight={100} />
      <div className="source-node">
        <div className="card-title" role="heading" aria-level={1}>
          {String(data.title ?? '')}
        </div>
        <div className="card-body nowheel">
          <MarkdownBody text={String(data.body ?? '')} />
        </div>
        <div className="card-footer">
          <Button variant="secondary" size="sm" className="nodrag" disabled={!flowId} onClick={() => {
              if (flowId) void openFlow(flowId);
            }}>
            <i className="bi bi-box-arrow-in-down-right"></i> Open
          </Button>
        </div>
        <Handle type="target" position={Position.Top} id="a" />
        <Handle type="source" position={Position.Bottom} id="b" />
        <Handle type="source" position={Position.Top} id="c" />
        <Handle type="target" position={Position.Bottom} id="d" />
        <Handle type="target" position={Position.Left} id="e" />
        <Handle type="source" position={Position.Right} id="f" />
        <Handle type="source" position={Position.Left} id="g" />
        <Handle type="target" position={Position.Right} id="h" />
      </div>
    </>
  );
}

export default memo(SubFlowNode);
