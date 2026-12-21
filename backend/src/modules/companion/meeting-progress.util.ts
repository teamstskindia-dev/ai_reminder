import { formatTime } from '../../common/utils/time.util';
import type { MeetingProgress } from './companion.copy';

/** The bot is done with these: the meeting is over whatever its calendar end says. */
const BOT_DONE = new Set(['uploading', 'processing', 'completed']);
/** The bot is in the call right now. */
const BOT_LIVE = new Set(['joining', 'waiting_room', 'in_progress']);
/** How long a meeting with no end time is taken to run. */
const NO_END_MS = 30 * 60_000;

type TimedMeeting = { status: string; startAt: Date; endAt: Date | null };

/**
 * Which of today's meetings are over and which comes next, so the headline stops saying "first at 3:00 PM"
 * once that meeting has happened. A meeting is over when the bot has finished with it or its end time
 * (30 minutes after the start, when the calendar gave no end) has passed; failed or skipped bots go by the
 * clock alone.
 */
export function meetingProgress(meetings: TimedMeeting[], now: Date, tz: string): MeetingProgress {
  let done = 0;
  let next: MeetingProgress['next'] = null;
  for (const m of meetings) {
    const end = m.endAt ?? new Date(m.startAt.getTime() + NO_END_MS);
    if (BOT_DONE.has(m.status) || (!BOT_LIVE.has(m.status) && end <= now)) {
      done++;
      continue;
    }
    next ??= { at: formatTime(m.startAt, tz), now: BOT_LIVE.has(m.status) || m.startAt <= now };
  }
  return { done, next };
}
