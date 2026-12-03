'use client';

import { useQuery } from '@tanstack/react-query';

import { api } from './client';
import { useApiMutation } from './mutation';
import { queryKeys } from './query-keys';
import type { AdminUser, AuthTokens } from './types';

export interface LoginInput {
  email: string;
  password: string;
  /** The authenticator code, sent after the API answered `twoFactorRequired`. */
  code?: string;
}

/** Signed in, or (two-factor admins, no code sent yet) asked for the authenticator code. */
export type LoginResult = { admin: AdminUser; tokens: AuthTokens } | { twoFactorRequired: true };

/** Shown once: the one-time recovery codes (only their hashes are kept). */
export interface RecoveryCodesResult {
  admin: AdminUser;
  recoveryCodes: string[];
}

export interface TwoFactorSetup {
  /** Base32 secret to type into the authenticator app. */
  secret: string;
  /** `otpauth://` link with the secret. */
  otpauthUrl: string;
}

export interface UpdateProfileInput {
  name?: string;
  avatarUrl?: string | null;
  currentPassword?: string;
  newPassword?: string;
}

export const authApi = {
  login: (body: LoginInput) => api.post<LoginResult>('/admin/auth/login', body, { skipAuthRetry: true }),
  logout: () => api.post<void>('/admin/auth/logout', undefined, { skipAuthRetry: true }),
  me: (signal?: AbortSignal) => api.get<AdminUser>('/admin/auth/me', undefined, signal),
  updateMe: (body: UpdateProfileInput) => api.patch<AdminUser>('/admin/auth/me', body),
  setupTwoFactor: () => api.post<TwoFactorSetup>('/admin/auth/two-factor/setup'),
  enableTwoFactor: (code: string) => api.post<RecoveryCodesResult>('/admin/auth/two-factor/enable', { code }),
  regenerateRecoveryCodes: (code: string) =>
    api.post<RecoveryCodesResult>('/admin/auth/two-factor/recovery-codes', { code }),
  disableTwoFactor: (body: { password: string; code: string }) =>
    api.post<AdminUser>('/admin/auth/two-factor/disable', body),
};

export function useSetupTwoFactor() {
  return useApiMutation({ mutationFn: () => authApi.setupTwoFactor() });
}

export function useEnableTwoFactor() {
  return useApiMutation({
    mutationFn: (code: string) => authApi.enableTwoFactor(code),
    invalidate: [queryKeys.auth.all, queryKeys.admins.all],
    success: () => 'Two-factor sign-in is on',
  });
}

export function useRegenerateRecoveryCodes() {
  return useApiMutation({
    mutationFn: (code: string) => authApi.regenerateRecoveryCodes(code),
    invalidate: [queryKeys.auth.all],
    success: () => 'New recovery codes created',
  });
}

export function useDisableTwoFactor() {
  return useApiMutation({
    mutationFn: authApi.disableTwoFactor,
    invalidate: [queryKeys.auth.all, queryKeys.admins.all],
    success: () => 'Two-factor sign-in is off',
  });
}

export function useMeQuery() {
  return useQuery({
    queryKey: queryKeys.auth.me(),
    queryFn: ({ signal }) => authApi.me(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useUpdateMe() {
  return useApiMutation({
    mutationFn: authApi.updateMe,
    invalidate: [queryKeys.auth.all, queryKeys.admins.all],
    success: (_data, vars) => (vars.newPassword ? 'Password changed' : 'Profile updated'),
  });
}
