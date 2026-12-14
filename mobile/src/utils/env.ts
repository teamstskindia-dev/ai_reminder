import * as Application from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

const PRODUCTION_API_ORIGIN = 'https://api.leogix.io';
const DEFAULT_API_ORIGIN = __DEV__ ? 'http://localhost:4000' : PRODUCTION_API_ORIGIN;

const configuredOrigin = trimTrailingSlash(process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_ORIGIN);

/**
 * Backend origin, e.g. https://api.leogix.io (clients append /api/v1 themselves). Release builds only ever talk
 * HTTPS, whatever the native cleartext setting of the build is (a release built from a development prebuild
 * still allows HTTP at the OS level): a non-https URL falls back to the production API.
 */
export const API_ORIGIN = __DEV__ || /^https:\/\//i.test(configuredOrigin) ? configuredOrigin : PRODUCTION_API_ORIGIN;

export const API_BASE_URL = `${API_ORIGIN}/api/v1`;

/** True when running inside the Expo Go client (no custom native code, no remote push on Android). */
export const IS_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/**
 * The installed app version. In Expo Go the native version is Expo Go's own, so we fall back to the
 * version from the app config there (and whenever the native value is unavailable).
 */
export function getAppVersion(): string {
  const configVersion = Constants.expoConfig?.version ?? '0.0.0';
  if (IS_EXPO_GO) return configVersion;
  return Application.nativeApplicationVersion ?? configVersion;
}

export function getBuildNumber(): string | null {
  if (IS_EXPO_GO) return null;
  return Application.nativeBuildVersion ?? null;
}

/** EAS project id used for Expo push tokens (from app.config.ts `extra.eas.projectId` or EAS metadata). */
export function getEasProjectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const fromExtra = extra?.eas?.projectId;
  if (typeof fromExtra === 'string' && fromExtra.length > 0) return fromExtra;
  const fromEas = Constants.easConfig?.projectId;
  return typeof fromEas === 'string' && fromEas.length > 0 ? fromEas : undefined;
}
