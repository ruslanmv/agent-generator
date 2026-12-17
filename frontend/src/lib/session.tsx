// Who is signed in, and what this server can do.
//
// On start the app asks the backend for the session (`/auth/session`) and its capabilities
// (`/capabilities`). Until both answer, the shell shows a loading screen; if the server
// cannot be reached, it shows that — never a pretend workspace.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, forgetTokens, rememberTokens, setSessionLostHandler } from '@/api/client';
import { auth, platform } from '@/api/endpoints';
import type { Capabilities, Session, User } from '@/api/types';

type State =
  | { status: 'loading' }
  | { status: 'offline'; error: ApiError | Error }
  | { status: 'ready'; session: Session; capabilities: Capabilities };

interface SessionValue {
  status: State['status'];
  error: ApiError | Error | null;
  session: Session | null;
  user: User | null;
  capabilities: Capabilities | null;
  reload: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name?: string) => Promise<void>;
  logout: (everywhere?: boolean) => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  const reload = useCallback(async () => {
    try {
      const [session, capabilities] = await Promise.all([auth.session(), platform.capabilities()]);
      setState({ status: 'ready', session, capabilities });
    } catch (error) {
      setState({ status: 'offline', error: error as Error });
    }
  }, []);

  useEffect(() => {
    void reload();
    setSessionLostHandler(() => void reload());
  }, [reload]);

  const login = useCallback(
    async (email: string, password: string) => {
      const pair = await auth.login(email, password);
      await rememberTokens(pair.access_token, pair.refresh_token);
      await reload();
    },
    [reload],
  );

  const register = useCallback(
    async (email: string, password: string, name?: string) => {
      const pair = await auth.register(email, password, name);
      await rememberTokens(pair.access_token, pair.refresh_token);
      await reload();
    },
    [reload],
  );

  const logout = useCallback(
    async (everywhere = false) => {
      try {
        if (everywhere) await auth.logoutAll();
        await auth.logout();
      } finally {
        await forgetTokens();
        await reload();
      }
    },
    [reload],
  );

  const value = useMemo<SessionValue>(
    () => ({
      status: state.status,
      error: state.status === 'offline' ? state.error : null,
      session: state.status === 'ready' ? state.session : null,
      user: state.status === 'ready' ? state.session.user ?? null : null,
      capabilities: state.status === 'ready' ? state.capabilities : null,
      reload,
      login,
      register,
      logout,
    }),
    [state, reload, login, register, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

/** Capabilities, once the app is past the loading screen. */
export function useCapabilities(): Capabilities {
  const { capabilities } = useSession();
  if (!capabilities) throw new Error('capabilities are not loaded yet');
  return capabilities;
}
