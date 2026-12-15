/** Includes the newer `/meet/abc-defg-hij` form (instant meetings); the API stores the canonical link. */
const MEET_RE = /^https:\/\/meet\.google\.com\/(?:meet\/)?[a-z0-9-]{3,}\/?(\?.*)?$/i;

/** Accepts "meet.google.com/abc-defg-hij" too, normalising to https. */
export function normalizeMeetUrl(input: string): string {
  const value = input.trim();
  if (!value) return value;
  if (/^meet\.google\.com\//i.test(value)) return `https://${value}`;
  if (/^http:\/\/meet\.google\.com\//i.test(value)) return value.replace(/^http:/i, 'https:');
  return value;
}

export function isMeetUrl(value: string): boolean {
  return MEET_RE.test(value);
}

// ---------- Video-call links from calendar invites (Google Meet, Zoom, Microsoft Teams) ----------
export type MeetingProvider = 'meet' | 'zoom' | 'teams';

/** No whitespace, quotes or angle brackets anywhere in the rest of the link. */
const REST = `[^\\s"'<>\`]*`;
/** zoom.us / zoomgov.com and their company subdomains (us02web.zoom.us, acme.zoom.us): join, webinar, start, personal room. */
const ZOOM_RE = new RegExp(`^https://(?:[a-z0-9-]+\\.)*(?:zoom\\.us|zoomgov\\.com)/(?:j|w|s|my|wc)/${REST}$`, 'i');
/** Teams work/school (teams.microsoft.com, teams.cloud.microsoft) and personal (teams.live.com): meeting join links only. */
const TEAMS_RE = new RegExp(`^https://(?:teams\\.microsoft\\.com|teams\\.cloud\\.microsoft|teams\\.live\\.com)/(?:l/meetup-join|meet)/${REST}$`, 'i');

const MEETING_HOST_RE = /^(?:meet\.google\.com|(?:[a-z0-9-]+\.)*(?:zoom\.us|zoomgov\.com)|teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com)\//i;

/** Trims, adds a missing https:// and upgrades http:// for known meeting hosts. Anything else is returned unchanged. */
export function normalizeMeetingUrl(input: string): string {
  const value = input.trim();
  if (MEETING_HOST_RE.test(value)) return `https://${value}`;
  if (/^http:\/\//i.test(value) && MEETING_HOST_RE.test(value.slice(7))) return `https://${value.slice(7)}`;
  return value;
}

/** Which video-call service a link belongs to, or null when it is not a recognised meeting link. */
export function meetingProvider(url: string): MeetingProvider | null {
  if (MEET_RE.test(url)) return 'meet';
  if (ZOOM_RE.test(url)) return 'zoom';
  if (TEAMS_RE.test(url)) return 'teams';
  return null;
}

export const MEETING_PROVIDER_NAME: Record<MeetingProvider, string> = {
  meet: 'Google Meet',
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
};

/** Short button label: "Meet", "Zoom", "Teams". */
export const MEETING_PROVIDER_SHORT: Record<MeetingProvider, string> = {
  meet: 'Meet',
  zoom: 'Zoom',
  teams: 'Teams',
};
