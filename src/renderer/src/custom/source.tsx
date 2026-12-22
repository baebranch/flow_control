import "./custom.css";
import { memo } from "react";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { PersistedResizer } from "./resizer";
import MarkdownBody from "./markdown_body";
import type { FlowNode } from "../designer/convert";


function Source({ id, data, selected }: NodeProps<FlowNode>) {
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
        <Handle type="source" position={Position.Top} id="a" />
        <Handle type="source" position={Position.Right} id="b" />
        <Handle type="source" position={Position.Bottom} id="c" />
        <Handle type="source" position={Position.Left} id="d" />
      </div>
    </>
  );
}

export default memo(Source);
