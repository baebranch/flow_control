import './app.css';
import 'bootstrap/dist/css/bootstrap.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import { useEffect, useMemo } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import type { FlowApi } from '../../shared/api';
import type { WindowContext } from '../../shared/types';
import Designer from './designer/designer';
import Picker from './picker/picker';
import { createDesignerStore, DesignerContext } from './designer/store';

function ProjectWindow({ api, context }: { api: FlowApi; context: Extract<WindowContext, { view: 'project' }> }) {
  const store = useMemo(() => createDesignerStore(api), [api]);
  useEffect(() => {
    void store.getState().init(context.project, context.lastFlowId);
    return () => store.getState().dispose();
  }, [store, context]);

  return (
    <DesignerContext.Provider value={{ store, api }}>
      <ReactFlowProvider>
        <Designer />
      </ReactFlowProvider>
    </DesignerContext.Provider>
  );
}

export default function App({ api, context }: { api: FlowApi; context: WindowContext }) {
  useEffect(() => {
    document.body.classList.toggle('designer-body', context.view === 'project');
  }, [context.view]);
  return context.view === 'project' ? <ProjectWindow api={api} context={context} /> : <Picker />;
}
