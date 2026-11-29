import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, setUnauthorizedHandler, type Me } from './api';

interface AuthApi {
  /** undefined = still checking; null = signed out. */
  me: Me | null | undefined;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const navigate = useNavigate();
  const location = useLocation();

  const refresh = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch {
      // Network error: keep current state; pages show their own errors.
      setMe((m) => (m === undefined ? null : m));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Any 401 from an authenticated call -> session is gone, go to /login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setMe(null);
      if (!location.pathname.startsWith('/login') && !location.pathname.startsWith('/s/')) {
        navigate('/login', { replace: true, state: { from: location.pathname, expired: true } });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, location.pathname]);

  const login = useCallback(async (username: string, password: string) => {
    setMe(await api.login(username, password));
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setMe(null);
      navigate('/login', { replace: true });
    }
  }, [navigate]);

  return <AuthContext.Provider value={{ me, login, logout, refresh }}>{children}</AuthContext.Provider>;
}
