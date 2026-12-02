// The provider behind useApp(): session, server address, live stream. Components only, so edits hot-update.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { pickServer, type LoginResult, type SessionInfo } from '@dinepos/shared';
import { ApiClient, type ApiError } from './api/client.js';
import { deviceTokenFromHash, loadDeviceToken, loadServerUrl, saveDeviceToken, saveServerUrl, servedByOutlet } from './api/settings.js';
import { StreamClient, streamUrl, type StreamStatus } from './api/stream.js';
import { Ctx, type AppContextValue, type PinRequest, type Session } from './app-context.js';
import { desktopBridge } from './desktop-bridge.js';

/** Which cached GET each stream topic refreshes. Events are triggers; data always comes from GETs (docs/04). */
const TOPIC_QUERIES: Record<string, string[]> = { floor: ['floor', 'catalog'], printers: ['printers', 'catalog', 'failed-prints'], menu: ['menu', 'catalog'], system: ['health', 'floor', 'config', 'staff', 'roles'], stock: ['stock', 'purchases', 'recipes', 'stock-usage', 'stock-moves'], reservations: ['reservations', 'waitlist'], online: ['online', 'online-orders'] };
const TOPICS = [...Object.keys(TOPIC_QUERIES), 'order:*'];
const SESSION_KEY = 'dinepos.session';
/** P2-17: which outlet server answered at this address (its server id, from /v1/health). */
const serverIdKey = (url: string) => `dinepos.serverId:${url}`;
/** How long the server may be out of reach before the terminal looks for it at a new address, then how often. */
const FOLLOW_FIRST_MS = 10_000;
const FOLLOW_EVERY_MS = 30_000;

/** Query keys a stream event should refresh. */
function queriesFor(topic: string): unknown[][] {
  if (topic.startsWith('order:')) return [['order', topic.slice('order:'.length)]];
  return (TOPIC_QUERIES[topic] ?? []).map((k) => [k]);
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function loadSession(): Session | null {
  try {
    const raw = storage()?.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [serverUrl, setUrl] = useState(() => loadServerUrl(storage(), window.location.search, servedByOutlet(window.location)));
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [session, setSession] = useState<Session | null>(loadSession);
  const [pinRequest, setPinRequest] = useState<PinRequest | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [deviceToken, setDeviceTokenState] = useState(() => {
    // P7-04: a token handed over in the address (browser demo) is kept like a paired one, then taken off the address
    const handed = deviceTokenFromHash(window.location.hash);
    if (handed) {
      saveDeviceToken(storage(), serverUrl, handed);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    return loadDeviceToken(storage(), serverUrl);
  });
  const deviceRef = useRef(deviceToken);
  deviceRef.current = deviceToken;
  const [needsPairing, setNeedsPairing] = useState(false);

  const dropSession = useCallback(() => {
    storage()?.removeItem(SESSION_KEY);
    setSession(null);
    setPinRequest((p) => {
      p?.resolve(null);
      return null;
    });
    queryClient.clear();
  }, [queryClient]);

  const saveSession = useCallback((s: Session | null) => {
    if (s) storage()?.setItem(SESSION_KEY, JSON.stringify(s));
    else storage()?.removeItem(SESSION_KEY);
    setSession(s);
  }, []);

  /** Shows the lock screen (keeps the sign-in; pending manager-PIN prompts are cancelled). */
  const markLocked = useCallback(() => {
    const s = sessionRef.current;
    if (!s || s.locked) return;
    setPinRequest((p) => {
      p?.resolve(null);
      return null;
    });
    saveSession({ ...s, locked: true });
  }, [saveSession]);

  const api = useMemo(
    () =>
      new ApiClient({
        baseUrl: serverUrl,
        getToken: () => sessionRef.current?.token ?? null,
        onUnauthenticated: dropSession,
        onSessionLocked: markLocked,
        getDeviceToken: () => deviceRef.current,
        onDeviceUnpaired: () => setNeedsPairing(true),
        requestManagerPin: (err: ApiError) => new Promise((resolve) => setPinRequest({ message: err.message, resolve })),
      }),
    [serverUrl, dropSession, markLocked],
  );

  const signIn = useCallback((r: LoginResult) => saveSession({ ...r }), [saveSession]);

  const signOut = useCallback(() => {
    void api.send('DELETE', '/v1/session').catch(() => undefined);
    dropSession();
  }, [api, dropSession]);

  const lock = useCallback(async () => {
    // Out of reach of the server, the terminal still locks; the unlock then checks the PIN once the server is back.
    await api.send('POST', '/v1/session/lock').catch((e: ApiError) => {
      if (e.code !== 'NETWORK') throw e;
    });
    markLocked();
  }, [api, markLocked]);

  const unlock = useCallback(
    async (pin: string) => {
      const token = sessionRef.current?.token;
      if (!token) return;
      const info = await api.send<SessionInfo>('POST', '/v1/session/unlock', { pin });
      saveSession({ ...info, token });
    },
    [api, saveSession],
  );

  // Nothing signs the terminal out by itself (docs/07, as in Tiffin POS): the sign-in survives idle time, closing the
  // app and a restart, until Sign out (or the server ends it: person deactivated, PIN or role changed).

  // A stored session is checked with the server at start (and its rights refreshed): a session from an
  // earlier run, another server or a deactivated person must not look signed in.
  const sessionToken = session?.token ?? null;
  const signedIn = Boolean(sessionToken);
  useEffect(() => {
    const updateSession = desktopBridge()?.updateSession;
    if (!updateSession) return;
    const report = () => void updateSession(signedIn).catch(() => undefined);
    report();
    window.addEventListener('online', report);
    return () => window.removeEventListener('online', report);
  }, [signedIn]);

  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    api.get<SessionInfo>('/v1/session').then(
      (info) => {
        if (cancelled || sessionRef.current?.token !== sessionToken) return;
        // A lock made while the server was out of reach stays until the PIN is typed.
        saveSession({ ...info, token: sessionToken, locked: sessionRef.current.locked });
      },
      () => undefined, // UNAUTHENTICATED already dropped it; a network error keeps it until the server is back
    );
    return () => {
      cancelled = true;
    };
  }, [api, sessionToken, saveSession]);

  // Another window of this terminal signed in or out.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SESSION_KEY) setSession(loadSession());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const stream = new StreamClient({
      url: streamUrl(serverUrl),
      topics: TOPICS,
      deviceToken: () => deviceRef.current,
      onUnpaired: () => setNeedsPairing(true),
      onEvent: (e) => {
        if (e.event === 'licence.changed') {
          for (const key of ['licence', 'licence-account', 'day']) void queryClient.invalidateQueries({ queryKey: [key] });
        }
        for (const queryKey of queriesFor(e.topic)) void queryClient.invalidateQueries({ queryKey });
      },
      onResync: () => void queryClient.invalidateQueries(),
      onStatus: (s) => {
        setStreamStatus(s);
        // Back online: anything may have changed while we were away.
        if (s === 'live') void queryClient.invalidateQueries();
      },
    });
    stream.start();
    return () => stream.stop();
  }, [serverUrl, queryClient, deviceToken]);

  // P2-17: remember which server this address is, so the terminal can follow it when the main PC gets a new address
  useEffect(() => {
    if (streamStatus !== 'live') return;
    api.get<{ serverId?: string }>('/v1/health').then(
      (h) => {
        if (h.serverId) storage()?.setItem(serverIdKey(serverUrl), h.serverId);
      },
      () => undefined,
    );
  }, [api, serverUrl, streamStatus]);

  // P2-17: out of reach for a while: ask the shop network where that same server is now (DinePOS app only). Another
  // outlet's server is never followed (different id). Same server, so the sign-in and this terminal's pairing carry on.
  useEffect(() => {
    const bridge = desktopBridge();
    const serverId = storage()?.getItem(serverIdKey(serverUrl));
    if (!bridge || !serverId || streamStatus === 'live') return;
    let stopped = false;
    const look = async () => {
      const found = await bridge.findServers().catch(() => []);
      const next = pickServer(found, serverId, serverUrl);
      if (stopped || !next || next === serverUrl) return;
      const store = storage();
      const token = loadDeviceToken(store, serverUrl);
      if (store) {
        if (token) saveDeviceToken(store, next, token);
        saveServerUrl(store, next);
        store.setItem(serverIdKey(next), serverId);
      }
      setUrl(next);
      setDeviceTokenState(token);
    };
    const first = setTimeout(() => void look(), FOLLOW_FIRST_MS);
    const every = setInterval(() => void look(), FOLLOW_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [serverUrl, streamStatus]);

  const value = useMemo<AppContextValue>(
    () => ({
      api,
      serverUrl,
      streamStatus,
      session,
      signIn,
      signOut,
      lock,
      unlock,
      pinRequest: pinRequest && {
        message: pinRequest.message,
        resolve: (pin) => {
          pinRequest.resolve(pin);
          setPinRequest(null);
        },
      },
      needsPairing,
      setDeviceToken: (token) => {
        saveDeviceToken(storage(), serverUrl, token);
        setDeviceTokenState(token);
        setNeedsPairing(false);
        queryClient.clear();
      },
      can: (right, withPin = false) => session?.rights.some((r) => r.right === right && (withPin || !r.needsPin)) ?? false,
      setServerUrl: (url) => {
        const store = storage();
        const clean = store ? saveServerUrl(store, url) : url;
        if (clean !== serverUrl) dropSession(); // a session belongs to one server
        queryClient.clear();
        setUrl(clean);
        setDeviceTokenState(loadDeviceToken(store, clean)); // a token belongs to one server
        setNeedsPairing(false);
      },
    }),
    [api, serverUrl, streamStatus, session, signIn, signOut, lock, unlock, pinRequest, queryClient, dropSession, needsPairing],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
