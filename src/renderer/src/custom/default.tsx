import "./custom.css";
import { memo } from "react";
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { PersistedResizer } from "./resizer";
import type { FlowNode } from "../designer/convert";


function Default({ id, data, selected }: NodeProps<FlowNode>) {
  return (
    <>
      <PersistedResizer nodeId={id} selected={selected} minWidth={150} minHeight={40} />
      <div className="source-node">
          {String(data.label ?? '')}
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

export default memo(Default);
