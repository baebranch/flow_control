import { NodeResizer } from '@xyflow/react';
import { useDesignerStore } from '../designer/store';

/** Resize handles that persist the final size once, when the resize ends. */
export function PersistedResizer({ nodeId, selected, minWidth, minHeight }: { nodeId: string; selected: boolean; minWidth: number; minHeight: number }) {
  const store = useDesignerStore();
  return (
    <NodeResizer
      color="#ff0071"
      isVisible={selected}
      minWidth={minWidth}
      minHeight={minHeight}
      onResizeEnd={(_event, params) => {
        void store.getState().persistResize(nodeId, params);
      }}
    />
  );
}
