// The Server status window (server.html; the tray's Server status on the main computer): the server's state and controls through the preload
// bridge (window.dineposServer). See electron/server-host.ts.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import { ServerPanel } from './ServerPanel.js';

const root = createRoot(document.getElementById('root')!);
root.render(
  <StrictMode>
    {window.dineposServer ? <ServerPanel bridge={window.dineposServer} /> : <p style={{ padding: 24 }}>Open this from the DinePOS icon by the clock (Server status).</p>}
  </StrictMode>,
);
