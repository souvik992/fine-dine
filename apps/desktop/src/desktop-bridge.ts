// P2-17: what the DinePOS app (Electron) offers this page through its preload (electron/pos-preload.ts). Absent in a
// browser (the /pos/ demo) and in tests: every caller falls back to doing without.
import type { FoundServer } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import type { ServerBridge } from './server/ServerPanel.js';

export interface DesktopBridge {
  /** mainComputer: this PC runs the outlet server inside DinePOS. */
  info(): Promise<{ mainComputer: boolean; version: string }>;
  /** The in-app update (electron/desktop-update.ts); absent in older DinePOS apps and in a browser. */
  update?: UpdateBridge;
  /** DinePOS servers that answered on the shop network (about 1.5 s). */
  findServers(): Promise<FoundServer[]>;
  /** The server controls (main computer only). */
  server: ServerBridge;
}

export type UpdateProgress =
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'verifying' | 'installing' }
  | { phase: 'failed'; message: string };

export interface UpdateStatus {
  installed: string;
  mainComputer: boolean;
  available: { version: string; notes: string; size: number } | null;
  justInstalled: { version: string; notes: string } | null;
  progress: UpdateProgress | null;
}

export interface UpdateBridge {
  /** null when this copy does not update itself (development, Mac, a browser) */
  status(): Promise<UpdateStatus | null>;
  install(): Promise<void>;
  stop(): Promise<void>;
  notesSeen(): Promise<void>;
  /** progress of an update under way, in every DinePOS window; returns the unsubscribe */
  onProgress(listener: (progress: UpdateProgress | null) => void): () => void;
}

declare global {
  interface Window {
    dineposDesktop?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge | null {
  return typeof window !== 'undefined' ? (window.dineposDesktop ?? null) : null;
}

let server: ServerBridge | null | undefined;
/** The server controls, always the same object (ServerPanel polls while it holds one). */
export function serverBridge(): ServerBridge | null {
  if (server === undefined) server = desktopBridge()?.server ?? null;
  return server;
}

export function useDesktopInfo() {
  const bridge = desktopBridge();
  const q = useQuery({ queryKey: ['desktop-info'], queryFn: () => bridge!.info(), enabled: !!bridge, staleTime: Infinity, gcTime: Infinity, retry: false });
  return q.data;
}

/** True on the main computer (DinePOS runs the outlet server here). */
export function useMainComputer(): boolean {
  return useDesktopInfo()?.mainComputer ?? false;
}
