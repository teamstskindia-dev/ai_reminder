import * as Linking from 'expo-linking';
import { router, type Href } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Alert } from 'react-native';

import type { FeatureKey } from '@/api/types';

import { API_ORIGIN } from './env';
import { reportError } from './logger';
import { safeUrl } from './safeUrl';
import { toast } from './toast';

/** Opens a vetted https URL in the in-app browser (SFSafariViewController / Custom Tabs). */
export async function openExternal(url: string): Promise<void> {
  const target = safeUrl(url);
  if (!target || target.kind !== 'external') return;
  try {
    await WebBrowser.openBrowserAsync(target.url, { enableBarCollapsing: true });
  } catch (error) {
    reportError(error, { source: 'open-browser' });
    toast("Couldn't open this link.");
  }
}

/**
 * Domains that open without a prompt: our own (the API's domain and its subdomains) and the services the app
 * itself links to. Any other https link from content (AI answers, summaries, emails, banners) asks first and
 * shows its domain, so a look-alike phishing link is never one tap away.
 */
const TRUSTED_DOMAINS = [
  'google.com',
  'notion.so',
  'linear.app',
  'todoist.com',
  'atlassian.net',
  'asana.com',
  'office.com',
  'live.com',
  'microsoft.com',
];

function hostOf(url: string): string | null {
  const match = /^https:\/\/([^/:?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : null;
}

/** "api.leogix.io" → "leogix.io" (our own domain, trusted with every subdomain). */
function ownDomain(): string | null {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(API_ORIGIN)?.[1]?.toLowerCase();
  if (!host || /^[\d.]+$/.test(host) || !host.includes('.')) return null;
  return host.split('.').slice(-2).join('.');
}

const matchesDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

export function isTrustedHost(host: string): boolean {
  const own = ownDomain();
  return (own !== null && matchesDomain(host, own)) || TRUSTED_DOMAINS.some((d) => matchesDomain(host, d));
}

function confirmOpen(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Open this link?',
      `It goes to ${host}. Only continue if you trust this website.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Open', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Opens a vetted https URL from untrusted content: links to unknown domains ask for confirmation first. */
export async function openExternalWithConfirm(url: string): Promise<void> {
  const target = safeUrl(url);
  if (!target || target.kind !== 'external') return;
  const host = hostOf(target.url);
  if (!host) return;
  if (!isTrustedHost(host) && !(await confirmOpen(host))) return;
  await openExternal(target.url);
}

const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;

/** Opens the mail app for a validated address (e.g. the configured support email). */
export async function openMail(address: string): Promise<void> {
  if (!EMAIL_RE.test(address)) return;
  try {
    await Linking.openURL(`mailto:${address}`);
  } catch {
    toast("Couldn't open your email app.");
  }
}

/** Whether a content link would do anything (used to hide CTAs with unsafe/unknown targets). */
export function isOpenableLink(url: string | null | undefined): boolean {
  return safeUrl(url) !== null;
}

/**
 * Opens any link from content (banners, markdown, notifications) through the allowlist: internal routes
 * navigate in-app (respecting feature flags), https opens the browser (after a prompt for unknown domains),
 * everything else is ignored.
 */
export async function openLink(url: string, isEnabled?: (feature: FeatureKey) => boolean): Promise<void> {
  const target = safeUrl(url);
  if (!target) return;
  if (target.kind === 'external') {
    await openExternalWithConfirm(target.url);
    return;
  }
  if (target.feature && isEnabled && !isEnabled(target.feature)) {
    toast("This feature isn't available right now.");
    return;
  }
  router.push(target.path as Href);
}
