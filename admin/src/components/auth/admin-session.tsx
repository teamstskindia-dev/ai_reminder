'use client';

import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';

import { authApi, useMeQuery } from '@/lib/api/auth';
import { isApiError, type ApiError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';
import type { AdminRole, AdminUser, SettingKey } from '@/lib/api/types';
import { hasRole, settingEditRole } from '@/lib/roles';

interface AdminSessionValue {
  admin: AdminUser | null;
  isLoading: boolean;
  error: ApiError | null;
  refetch: () => void;
  /** True when the signed-in admin has at least `min`. False while the session is loading. */
  can: (min: AdminRole) => boolean;
  canEditSetting: (key: SettingKey) => boolean;
  logout: () => Promise<void>;
}

const AdminSessionContext = createContext<AdminSessionValue | null>(null);

export function AdminSessionProvider({ children }: { children: ReactNode }) {
  const query = useMeQuery();
  const queryClient = useQueryClient();
  const router = useRouter();
  const admin = query.data ?? null;
  const { refetch } = query;
  /** The panel requires two-factor sign-in and this admin has not set it up: only the profile is usable. */
  const mustSetUpTwoFactor = Boolean(admin?.twoFactorRequired && !admin.twoFactorEnabled);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
      logger.info('admin signed out');
    } catch (error) {
      // Even if the API is unreachable, drop local state and go to the login screen.
      logger.warn('logout request failed', { code: isApiError(error) ? error.code : 'UNKNOWN' });
    }
    await queryClient.cancelQueries();
    queryClient.clear();
    router.replace('/login');
  }, [queryClient, router]);

  const value = useMemo<AdminSessionValue>(
    () => ({
      admin,
      isLoading: query.isPending,
      error: (query.error as ApiError | null) ?? null,
      refetch: () => void refetch(),
      can: (min) => hasRole(admin?.role, min),
      canEditSetting: (key) => hasRole(admin?.role, settingEditRole(key)),
      logout,
    }),
    [admin, query.isPending, query.error, refetch, logout],
  );

  return (
    <AdminSessionContext.Provider value={value}>
      {mustSetUpTwoFactor ? (
        // Rendered only for a signed-in admin (never while prerendering), inside Suspense as usePathname requires.
        <Suspense fallback={null}>
          <TwoFactorSetupGate>{children}</TwoFactorSetupGate>
        </Suspense>
      ) : (
        children
      )}
    </AdminSessionContext.Provider>
  );
}

/**
 * Two-factor sign-in is required and not set up yet: every page except the profile (where it is set up) would
 * only get 403s from the API, so it is not rendered and the admin is sent to the profile.
 */
function TwoFactorSetupGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const blocked = pathname !== '/profile';

  useEffect(() => {
    if (blocked) router.replace('/profile');
  }, [blocked, router]);

  return blocked ? null : <>{children}</>;
}

export function useAdminSession(): AdminSessionValue {
  const ctx = useContext(AdminSessionContext);
  if (!ctx) throw new Error('useAdminSession must be used inside <AdminSessionProvider>');
  return ctx;
}

export function useCan(): (min: AdminRole) => boolean {
  return useAdminSession().can;
}
