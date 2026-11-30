import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { ReminderRow } from '../../infra/prisma/models';
import { removeJob, upsertJob } from '../../infra/queue/job-utils';
import { JOB, JobId, QUEUE, ReminderJob } from '../../infra/queue/queue.constants';
import { RemindersRepository } from './reminders.repository';

/** A reminder younger than this is skipped by the safety check: its own request may still be scheduling it. */
export const RECONCILE_GRACE_MS = 2 * 60_000;
/** A reminder whose job went missing still fires late, up to this long after its time; older ones are missed. */
export const MAX_LATE_MS = 24 * 3600_000;
/** "Meeting in 10 minutes" is useless once the meeting has started: it is never sent later than this. */
export const MEETING_REMINDER_MAX_LATE_MS = 10 * 60_000;
const PAGE = 500;
/** Job states that will still fire. */
const LIVE_STATES = new Set(['waiting', 'delayed', 'prioritized', 'waiting-children']);

export interface ReconcileResult {
  checked: number;
  rescheduled: number;
  missed: number;
}

/** Keeps one delayed `notifications` job (`reminder-{id}`) per pending reminder row. */
@Injectable()
export class ReminderSchedulerService {
  private readonly logger = new Logger(ReminderSchedulerService.name);

  constructor(
    @InjectQueue(QUEUE.NOTIFICATIONS) private readonly queue: Queue,
    private readonly reminders: RemindersRepository,
  ) {}

  async schedule(reminder: Pick<ReminderRow, 'id' | 'remindAt' | 'status' | 'jobId'>): Promise<void> {
    if (reminder.status !== 'pending') {
      await this.unschedule(reminder.id);
      return;
    }
    const jobId = JobId.reminder(reminder.id);
    await upsertJob<ReminderJob>(
      this.queue,
      JOB.REMINDER,
      { reminderId: reminder.id, remindAt: reminder.remindAt.toISOString() },
      { jobId, delay: Math.max(0, reminder.remindAt.getTime() - Date.now()) },
    );
    if (reminder.jobId !== jobId) await this.reminders.update(reminder.id, { jobId });
  }

  unschedule(reminderId: string): Promise<boolean> {
    return removeJob(this.queue, JobId.reminder(reminderId));
  }

  /**
   * Safety check (worker, every 15 minutes): every pending reminder must have a live job for its current
   * time. A job goes missing when Redis was briefly down while the reminder was saved, or when Redis lost
   * its data; without this the reminder stays "pending" and never goes off. Missing or stale jobs are
   * scheduled again (a reminder already due fires now); one too late to be useful is marked failed.
   */
  async reconcile(now: Date = new Date()): Promise<ReconcileResult> {
    const result: ReconcileResult = { checked: 0, rescheduled: 0, missed: 0 };
    const createdBefore = new Date(now.getTime() - RECONCILE_GRACE_MS);
    let afterId: string | null = null;
    for (;;) {
      const page = await this.reminders.pendingPage(afterId, createdBefore, PAGE);
      for (const r of page) {
        result.checked++;
        try {
          const outcome = await this.reconcileOne(r, now);
          if (outcome === 'rescheduled') result.rescheduled++;
          if (outcome === 'missed') result.missed++;
        } catch (err) {
          // One bad row (or a Redis blip) must not stop the rest; the next run tries again.
          this.logger.warn({ reminderId: r.id, errName: (err as Error).name }, 'reminder safety check failed');
        }
      }
      if (page.length < PAGE) break;
      afterId = page[page.length - 1].id;
    }
    if (result.rescheduled || result.missed) this.logger.warn({ ...result }, 'reminders without a job repaired');
    return result;
  }

  private async reconcileOne(
    r: Pick<ReminderRow, 'id' | 'remindAt'>,
    now: Date,
  ): Promise<'ok' | 'rescheduled' | 'missed'> {
    if (await this.hasLiveJob(r)) return 'ok';
    // Re-read: the reminder may have been changed, sent or rescheduled while this run was going.
    const fresh = await this.reminders.findById(r.id);
    if (!fresh || fresh.status !== 'pending') return 'ok';
    if (fresh.remindAt.getTime() !== r.remindAt.getTime() && (await this.hasLiveJob(fresh))) return 'ok';
    const late = now.getTime() - fresh.remindAt.getTime();
    const maxLate = fresh.type === 'meeting_upcoming' ? MEETING_REMINDER_MAX_LATE_MS : MAX_LATE_MS;
    if (late > maxLate) {
      await this.reminders.update(fresh.id, {
        status: 'failed',
        failureReason: 'Missed: its scheduled job was lost and it was too late to send',
      });
      return 'missed';
    }
    await this.schedule(fresh);
    return 'rescheduled';
  }

  /** True when a job exists that will fire (or is firing) for this exact reminder time. */
  private async hasLiveJob(r: Pick<ReminderRow, 'id' | 'remindAt'>): Promise<boolean> {
    const job = await this.queue.getJob(JobId.reminder(r.id));
    if (!job) return false;
    const state = await job.getState();
    if (state === 'active') return true;
    if (!LIVE_STATES.has(state)) return false;
    const data = job.data as Partial<ReminderJob>;
    // A job left with an old time would be skipped as stale by the dispatcher.
    return !!data.remindAt && new Date(data.remindAt).getTime() === r.remindAt.getTime();
  }
}
