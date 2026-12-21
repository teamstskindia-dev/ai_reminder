import { meetingProgress } from './meeting-progress.util';

describe('meetingProgress', () => {
  const tz = 'Asia/Kolkata';
  // 15:16 IST
  const now = new Date('2026-12-21T09:46:00Z');
  const at = (iso: string) => new Date(iso);

  it('counts a meeting whose end has passed as done, even if the bot never ran', () => {
    const m = { status: 'scheduled', startAt: at('2026-12-21T09:30:00Z'), endAt: at('2026-12-21T09:33:00Z') };
    expect(meetingProgress([m], now, tz)).toEqual({ done: 1, next: null });
  });

  it('counts a meeting the bot has finished as done before its calendar end', () => {
    const m = { status: 'processing', startAt: at('2026-12-21T09:30:00Z'), endAt: at('2026-12-21T10:00:00Z') };
    expect(meetingProgress([m], now, tz)).toEqual({ done: 1, next: null });
  });

  it('marks a running meeting as on now and names the next one', () => {
    const live = { status: 'in_progress', startAt: at('2026-12-21T09:30:00Z'), endAt: at('2026-12-21T09:40:00Z') };
    expect(meetingProgress([live], now, tz).next).toEqual({ at: '3:00 PM', now: true });

    const later = { status: 'scheduled', startAt: at('2026-12-21T10:30:00Z'), endAt: at('2026-12-21T11:00:00Z') };
    const past = { status: 'completed', startAt: at('2026-12-21T04:30:00Z'), endAt: at('2026-12-21T05:00:00Z') };
    expect(meetingProgress([past, later], now, tz)).toEqual({ done: 1, next: { at: '4:00 PM', now: false } });
  });

  it('gives a meeting with no end time 30 minutes', () => {
    const m = { status: 'scheduled', startAt: at('2026-12-21T09:30:00Z'), endAt: null };
    expect(meetingProgress([m], now, tz)).toEqual({ done: 0, next: { at: '3:00 PM', now: true } });
    expect(meetingProgress([m], at('2026-12-21T10:01:00Z'), tz)).toEqual({ done: 1, next: null });
  });
});
