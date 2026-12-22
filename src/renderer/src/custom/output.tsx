import "./custom.css";
import { memo } from "react";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { PersistedResizer } from "./resizer";
import MarkdownBody from "./markdown_body";
import type { FlowNode } from "../designer/convert";


function Output({ id, data, selected }: NodeProps<FlowNode>) {
  return (
    <>
      <PersistedResizer nodeId={id} selected={selected} minWidth={150} minHeight={40} />
      <div className="source-node">
        <div className="node-label nowheel">
          <MarkdownBody text={String(data.label ?? '')} />
        </div>
        <Handle type="target" position={Position.Top} id="a" />
        <Handle type="target" position={Position.Bottom} id="c" />
        <Handle type="source" position={Position.Top} id="b" />
        <Handle type="source" position={Position.Bottom} id="d" />
      </div>
    </>
  );
}

export default memo(Output);
