import React from 'react';
import ReactDOM from 'react-dom/client';

import App from './app';
import './index.css';
import { getApi } from './api';
import { followSystemTheme } from './theme';

followSystemTheme();

const root = ReactDOM.createRoot(document.getElementById('root')!);
const api = getApi();

void api.getContext().then(
  (context) => {
    root.render(
      <React.StrictMode>
        <App api={api} context={context} />
      </React.StrictMode>,
    );
  },
  (err: unknown) => {
    root.render(<pre style={{ padding: 20 }}>Could not start: {String(err)}</pre>);
  },
);
