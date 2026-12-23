'use client';

import { AccountType, isAccountType } from '@studiq/authz';
import type { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiGet } from '@/lib/api';
import { resetUserScopedCache } from '@/lib/query-cache';

type AuthContextType = {
  user: User | null;
  session: Session | null;
  /**
   * The persona the verified access token carries. `null` means the token has
   * none, which is not the same as the row: the row is fresh even when the
   * cookie is stale, so only this value may gate the first-run shell
   * (ADR-0016 §4.3).
   */
  claimedAccountType: AccountType | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | null>(null);

export const AuthProvider = ({
  children,
  initialAuth,
}: {
  children: React.ReactNode;
  /**
   * Verified session resolved on the server for the app surface. When present
   * the provider starts settled and skips the mount `/auth/me` read; when
   * absent (public routes, failed bootstrap) the existing client flow runs.
   */
  initialAuth?: {
    user: User;
    session: Session;
    claimedAccountType: AccountType | null;
  } | null;
}) => {
  const initial = initialAuth ?? null;
  const [user, setUser] = useState<User | null>(initial?.user ?? null);
  const [session, setSession] = useState<Session | null>(initial?.session ?? null);
  const [claimedAccountType, setClaimedAccountType] = useState<AccountType | null>(
    initial?.claimedAccountType ?? null,
  );
  const [isLoading, setIsLoading] = useState(initial === null);
  const queryClient = useQueryClient();
  // `undefined` = not resolved yet, so the first `/auth/me` on a normal page
  // load is not mistaken for an identity change.
  const userIdRef = useRef<string | null | undefined>(initial?.user.id);
  const skipMountRefresh = useRef(initial !== null);

  const refresh = useCallback(async () => {
    try {
      setIsLoading(true);
      const data = await apiGet<{
        user: User | null;
        session: Session | null;
        claimedAccountType: unknown;
      }>('/api/v1/auth/me');

      const nextUser = data.user;

      // Drop the previous identity's cache (including any anonymous-phase 401)
      // before the next render, so consumers never read it under the new user.
      resetUserScopedCache(queryClient, userIdRef.current, nextUser?.id ?? null);
      userIdRef.current = nextUser?.id ?? null;

      setClaimedAccountType(
        isAccountType(data.claimedAccountType) ? data.claimedAccountType : null,
      );

      if (nextUser) {
        setUser(nextUser);
        setSession(data.session);
      } else {
        setUser(null);
        setSession(null);
      }
    } catch {
      // Fail closed: the catch treats `/auth/me` as unauthenticated, so keeping
      // the previous identity's cached rows would be the worse outcome.
      resetUserScopedCache(queryClient, userIdRef.current, null);
      userIdRef.current = null;
      setClaimedAccountType(null);
      setUser(null);
      setSession(null);
    } finally {
      setIsLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    if (skipMountRefresh.current) {
      skipMountRefresh.current = false;
      return;
    }
    void refresh();
  }, [refresh]);

  return (
    <AuthContext.Provider value={{ user, session, claimedAccountType, isLoading, refresh }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
