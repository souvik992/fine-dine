import type { LoginResult, Right, SessionInfo } from '@dinepos/shared';
import { createContext, useContext, type Context } from 'react';
import type { ApiClient } from './api/client.js';
import type { StreamStatus } from './api/stream.js';

// The app context and its hook. The provider lives in app-provider.tsx: a file that exports only
// components hot-updates in place, while one that mixes components and other exports reloads the page.

/** The signed-in person on this terminal. */
export interface Session extends SessionInfo {
  token: string;
  /** Locked with the Lock button (here, in another window or before a restart): only this person's PIN continues. */
  locked?: boolean;
}

/** A pending "manager PIN please" prompt (shown by ManagerPinDialog). */
export interface PinRequest {
  message: string;
  resolve: (pin: string | null) => void;
}

export interface AppContextValue {
  api: ApiClient;
  serverUrl: string;
  setServerUrl: (url: string) => void;
  streamStatus: StreamStatus;
  session: Session | null;
  signIn: (result: LoginResult) => void;
  /** Ends the session on the server and shows the sign-in screen. */
  signOut: () => void;
  /** The Lock button: keeps the sign-in and shows the lock screen until the same person's PIN. */
  lock: () => Promise<void>;
  /** Checks the signed-in person's PIN with the server and leaves the lock screen (throws ApiError). */
  unlock: (pin: string) => Promise<void>;
  /** Whether the signed-in role has a right; `withPin` also accepts rights that need a manager PIN. */
  can: (right: Right, withPin?: boolean) => boolean;
  pinRequest: PinRequest | null;
  /** P2-02: the server does not know this terminal; show the pairing screen. */
  needsPairing: boolean;
  /** Store the token a pairing produced and start again as a paired terminal. */
  setDeviceToken: (token: string | null) => void;
}

// Kept across hot updates: a fresh context on every edit (here or in anything this file imports)
// would cut the running app off from its provider and crash it until a full reload.
const hotData = import.meta.hot?.data as { ctx?: Context<AppContextValue | null> } | undefined;
export const Ctx: Context<AppContextValue | null> = hotData?.ctx ?? createContext<AppContextValue | null>(null);
if (hotData) hotData.ctx = Ctx;

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}
