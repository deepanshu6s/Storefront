import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  rawApiRequest,
  readCsrfCookie,
  type ApiSuccessEnvelope,
  type RequestOptions,
} from '../../lib/api';
import { withCrossTabRefreshLock } from '../../lib/refreshLock';

export type UserRole = 'CUSTOMER' | 'VENDOR' | 'ADMIN_OPS' | 'SUPER_ADMIN';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roles: UserRole[];
  isActive: boolean;
}

interface AuthSessionPayload {
  user: AuthUser;
  accessToken: string;
  expiresInSeconds: number;
}

export interface AuthContextValue {
  user: AuthUser | null;
  isInitializing: boolean;
  isAuthenticated: boolean;
  hasRole: (role: UserRole) => boolean;
  hasAnyRole: (...roles: UserRole[]) => boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (email: string, password: string, fullName: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshSession: () => Promise<string | null>;
  apiRequest: <T>(
    path: string,
    options?: Omit<RequestOptions, 'accessToken'>,
  ) => Promise<ApiSuccessEnvelope<T>>;
  clearSessionLocal: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  // Access JWT lives strictly in memory (never localStorage, sessionStorage, or IndexedDB).
  const accessTokenRef = useRef<string | null>(null);
  // Intra-tab single-flight promise prevents duplicate refreshes inside one tab.
  const inFlightRefreshRef = useRef<Promise<string | null> | null>(null);
  // SEC-P2-03: Monotonic epoch prevents late refresh responses from resurrecting a cleared/old session.
  const sessionEpochRef = useRef(0);

  const clearSessionLocal = useCallback(() => {
    sessionEpochRef.current += 1;
    accessTokenRef.current = null;
    setUser(null);
  }, []);

  const refreshSession = useCallback(async (): Promise<string | null> => {
    if (inFlightRefreshRef.current) {
      return inFlightRefreshRef.current;
    }
    const startEpoch = sessionEpochRef.current;

    const promise = withCrossTabRefreshLock(async (signal) => {
      if (sessionEpochRef.current !== startEpoch) {
        return null;
      }
      try {
        const res = await rawApiRequest<AuthSessionPayload>('/auth/refresh', {
          method: 'POST',
          includeCsrf: true,
          signal,
        });
        if (sessionEpochRef.current !== startEpoch) {
          return null;
        }
        accessTokenRef.current = res.data.accessToken;
        setUser(res.data.user);
        return res.data.accessToken;
      } catch {
        if (sessionEpochRef.current === startEpoch) {
          accessTokenRef.current = null;
          setUser(null);
        }
        return null;
      }
    }).finally(() => {
      inFlightRefreshRef.current = null;
    });

    inFlightRefreshRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      // Only attempt silent restore when a session CSRF cookie is present.
      if (!readCsrfCookie()) {
        if (active) setIsInitializing(false);
        return;
      }
      await refreshSession();
      if (active) setIsInitializing(false);
    };
    void bootstrap();
    return () => {
      active = false;
    };
  }, [refreshSession]);

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    sessionEpochRef.current += 1;
    const res = await rawApiRequest<AuthSessionPayload>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    accessTokenRef.current = res.data.accessToken;
    setUser(res.data.user);
    return res.data.user;
  }, []);

  const register = useCallback(
    async (email: string, password: string, fullName: string): Promise<AuthUser> => {
      sessionEpochRef.current += 1;
      const res = await rawApiRequest<AuthSessionPayload>('/auth/register', {
        method: 'POST',
        body: { email, password, fullName },
      });
      accessTokenRef.current = res.data.accessToken;
      setUser(res.data.user);
      return res.data.user;
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await rawApiRequest('/auth/logout', {
        method: 'POST',
        includeCsrf: true,
      });
    } catch {
      // Always clear in-memory session even if network/server logout fails.
    } finally {
      clearSessionLocal();
    }
  }, [clearSessionLocal]);

  const logoutAll = useCallback(async (): Promise<void> => {
    try {
      let token = accessTokenRef.current;
      try {
        await rawApiRequest('/auth/logout-all', {
          method: 'POST',
          accessToken: token,
          includeCsrf: true,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && err.code === 'TOKEN_EXPIRED') {
          token = await refreshSession();
          if (token) {
            await rawApiRequest('/auth/logout-all', {
              method: 'POST',
              accessToken: token,
              includeCsrf: true,
            });
          }
        }
      }
    } finally {
      clearSessionLocal();
    }
  }, [clearSessionLocal, refreshSession]);

  const apiRequest = useCallback(
    async <T,>(
      path: string,
      options: Omit<RequestOptions, 'accessToken'> = {},
    ): Promise<ApiSuccessEnvelope<T>> => {
      try {
        return await rawApiRequest<T>(path, {
          ...options,
          accessToken: accessTokenRef.current,
        });
      } catch (err) {
        // Only retry once on genuine TOKEN_EXPIRED (never on ACCOUNT_DISABLED / FORBIDDEN / INVALID).
        if (err instanceof ApiError && err.status === 401 && err.code === 'TOKEN_EXPIRED') {
          const nextToken = await refreshSession();
          if (!nextToken) {
            throw err;
          }
          return rawApiRequest<T>(path, {
            ...options,
            accessToken: nextToken,
          });
        }
        throw err;
      }
    },
    [refreshSession],
  );

  const hasRole = useCallback((role: UserRole) => Boolean(user?.roles.includes(role)), [user]);

  const hasAnyRole = useCallback(
    (...roles: UserRole[]) => Boolean(user && roles.some((r) => user.roles.includes(r))),
    [user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isInitializing,
      isAuthenticated: Boolean(user),
      hasRole,
      hasAnyRole,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      apiRequest,
      clearSessionLocal,
    }),
    [
      user,
      isInitializing,
      hasRole,
      hasAnyRole,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      apiRequest,
      clearSessionLocal,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
