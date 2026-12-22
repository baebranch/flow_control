import "./custom.css";
import { memo } from "react";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { PersistedResizer } from "./resizer";
import MarkdownBody from "./markdown_body";
import type { FlowNode } from "../designer/convert";


function Input({ id, data, selected }: NodeProps<FlowNode>) {
  return (
    <>
      <PersistedResizer nodeId={id} selected={selected} minWidth={150} minHeight={40} />
      <div className="source-node">
        <div className="node-label nowheel">
          <MarkdownBody text={String(data.label ?? '')} />
        </div>
        <Handle type="target" position={Position.Bottom} id="b" />
        <Handle type="target" position={Position.Top} id="d" />
        <Handle type="source" position={Position.Bottom} id="a" />
        <Handle type="source" position={Position.Top} id="c" />
      </div>
    </>
  );
}

export default memo(Input);
