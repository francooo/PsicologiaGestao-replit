import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as SecureStore from 'expo-secure-store';
import { useQueryClient } from '@tanstack/react-query';

import { authApi } from '@/api/auth';
import Toast from 'react-native-toast-message';

import {
  ApiError,
  setAccessExpiredHandler,
  setActiveCompanyId,
  setAuthToken,
  setCompanyChangedHandler,
  setUnauthorizedHandler,
} from '@/api/client';
import type { Role, User } from '@/types/api';

const TOKEN_KEY = 'consultapsi.session';

type AuthContextValue = {
  user: User | null;
  isLoading: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signInWithToken: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Re-reads /api/user (after profile/photo changes) and returns it. */
  refreshUser: () => Promise<User>;
  /** Makes another company active; cached data belongs to the old one, so it is dropped. */
  switchCompany: (companyId: number) => Promise<void>;
  hasRole: (...roles: Role[]) => boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const clearSession = useCallback(async () => {
    setAuthToken(null);
    setUser(null);
    queryClient.clear();
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
  }, [queryClient]);

  // Restore the saved session on app start
  useEffect(() => {
    (async () => {
      try {
        const token = await SecureStore.getItemAsync(TOKEN_KEY);
        if (token) {
          setAuthToken(token);
          setUser(await authApi.me());
        }
      } catch (error) {
        // Only drop the token when the server rejected it (not on network errors)
        if (error instanceof ApiError && error.status === 401) await clearSession();
      } finally {
        setIsLoading(false);
      }
    })();
  }, [clearSession]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearSession();
    });
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  const signInWithToken = useCallback(async (token: string) => {
    setAuthToken(token);
    try {
      const me = await authApi.me();
      await SecureStore.setItemAsync(TOKEN_KEY, token);
      setUser(me);
    } catch (error) {
      setAuthToken(null);
      throw error;
    }
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    const { user: loggedUser, token } = await authApi.login(username, password);
    setAuthToken(token);
    await SecureStore.setItemAsync(TOKEN_KEY, token);
    setUser(loggedUser);
  }, []);

  const signOut = useCallback(async () => {
    await authApi.logout().catch(() => {});
    await clearSession();
  }, [clearSession]);

  const refreshUser = useCallback(async () => {
    const me = await authApi.me();
    setUser(me);
    return me;
  }, []);

  // The clinic's access ended while the app was open: several queries fail at once, reload the user only once.
  // With accessExpired in /api/user the root layout swaps the app for the "acesso vencido" notice.
  const reloadingUser = useRef(false);
  useEffect(() => {
    setAccessExpiredHandler(() => {
      if (reloadingUser.current) return;
      reloadingUser.current = true;
      refreshUser()
        .catch(() => {})
        .finally(() => {
          reloadingUser.current = false;
        });
    });
    return () => setAccessExpiredHandler(null);
  }, [refreshUser]);

  const switchCompany = useCallback(
    async (companyId: number) => {
      const me = await authApi.switchCompany(companyId);
      queryClient.clear();
      setUser(me);
    },
    [queryClient],
  );

  // Every request says which clinic the app shows (X-Company-Id): the server refuses it before
  // saving anything when the session's clinic is another one (409 COMPANY_CHANGED).
  const shownCompany = useRef<User['activeCompany']>(null);
  useEffect(() => {
    shownCompany.current = user?.activeCompany ?? null;
    setActiveCompanyId(user?.activeCompany?.id ?? null);
  }, [user]);

  // Several queries fail at once: reload the clinic only once, then say where the person is now
  const reloadingCompany = useRef(false);
  useEffect(() => {
    setCompanyChangedHandler((body) => {
      if (reloadingCompany.current) return;
      reloadingCompany.current = true;
      const previous = shownCompany.current;
      refreshUser()
        .then((me) => {
          queryClient.clear();
          const now = me.activeCompany?.name ?? body.activeCompanyName;
          const canGoBack = !!previous && previous.id !== me.activeCompany?.id;
          Toast.show({
            type: 'info',
            text1: 'A clínica ativa mudou',
            text2: [now ? `Você está agora em ${now}.` : null, canGoBack ? `Toque aqui para voltar para ${previous!.name}.` : null]
              .filter(Boolean)
              .join(' '),
            visibilityTime: canGoBack ? 10000 : 5000,
            onPress: canGoBack
              ? () => {
                  Toast.hide();
                  switchCompany(previous!.id).catch(() => {});
                }
              : undefined,
          });
        })
        .catch(() => {})
        .finally(() => {
          reloadingCompany.current = false;
        });
    });
    return () => setCompanyChangedHandler(null);
  }, [refreshUser, queryClient, switchCompany]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      signIn,
      signInWithToken,
      signOut,
      refreshUser,
      switchCompany,
      hasRole: (...roles) => !!user && roles.includes(user.role),
    }),
    [user, isLoading, signIn, signInWithToken, signOut, refreshUser, switchCompany],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
