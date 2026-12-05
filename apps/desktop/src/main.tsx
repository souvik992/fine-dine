import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { AppProvider } from './app-provider.js';
import { KeyboardLayer } from './keyboard/KeyboardLayer.js';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The stream invalidates on change; refetch on focus covers a terminal that slept.
      staleTime: 5_000,
      retry: 1,
      refetchOnWindowFocus: true,
      // The outlet server is on this PC or the shop's LAN, not the internet. With the default ('online'), a window
      // `offline` event (Wi-Fi dropping, Windows still bringing the network up on first start) paused every query
      // with no request and no error, leaving "Connecting…" on screen for ever. Always ask; a failure shows the error.
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AppProvider>
        <App />
        <KeyboardLayer />
      </AppProvider>
    </QueryClientProvider>
  </StrictMode>,
);
