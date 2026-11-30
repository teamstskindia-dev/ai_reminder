import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { JOB } from '../../infra/queue/queue.constants';
import { MAX_LATE_MS, MEETING_REMINDER_MAX_LATE_MS, ReminderSchedulerService } from './reminder-scheduler.service';
import type { RemindersRepository } from './reminders.repository';

const NOW = new Date();
const at = (msFromNow: number) => new Date(NOW.getTime() + msFromNow);

interface Rem {
  id: string;
  remindAt: Date;
  type: string;
  status: string;
  jobId: string | null;
}
interface FakeJob {
  state: string;
  data: { reminderId: string; remindAt: string };
}

function setup(reminders: Rem[], jobs: Record<string, FakeJob> = {}) {
  const added: { name: string; data: { reminderId: string; remindAt: string }; delay?: number }[] = [];
  const queue = {
    getJob: jest.fn((id: string) => {
      const j = jobs[id];
      if (!j) return Promise.resolve(undefined);
      return Promise.resolve({
        data: j.data,
        timestamp: Date.now(),
        delay: 0,
        getState: () => Promise.resolve(j.state),
        remove: jest.fn(() => {
          delete jobs[id];
          return Promise.resolve();
        }),
      });
    }),
    add: jest.fn((name: string, data: { reminderId: string; remindAt: string }, opts: { delay?: number }) => {
      added.push({ name, data, delay: opts.delay });
      return Promise.resolve();
    }),
  };
  const repo = {
    pendingPage: jest.fn((afterId: string | null) =>
      Promise.resolve(afterId ? [] : reminders.filter((r) => r.status === 'pending')),
    ),
    findById: jest.fn((id: string) => Promise.resolve(reminders.find((r) => r.id === id) ?? null)),
    update: jest.fn((id: string, data: Partial<Rem>) => {
      const r = reminders.find((x) => x.id === id) as Rem;
      Object.assign(r, data);
      return Promise.resolve(r);
    }),
  };
  const service = new ReminderSchedulerService(queue as unknown as Queue, repo as unknown as RemindersRepository);
  return { service, added, repo, reminders };
}

const pending = (id: string, remindAt: Date, type = 'custom'): Rem => ({
  id,
  remindAt,
  type,
  status: 'pending',
  jobId: `reminder-${id}`,
});

describe('ReminderSchedulerService.reconcile', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterAll(() => jest.restoreAllMocks());

  it('schedules again a pending reminder whose job is missing', async () => {
    const { service, added } = setup([pending('r1', at(3600_000))]);
    const res = await service.reconcile(NOW);
    expect(res).toEqual({ checked: 1, rescheduled: 1, missed: 0 });
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      name: JOB.REMINDER,
      data: { reminderId: 'r1', remindAt: at(3600_000).toISOString() },
    });
  });

  it('leaves a reminder alone when its job is waiting for the right time', async () => {
    const r = pending('r1', at(3600_000));
    const { service, added } = setup([r], {
      'reminder-r1': { state: 'delayed', data: { reminderId: 'r1', remindAt: r.remindAt.toISOString() } },
    });
    expect(await service.reconcile(NOW)).toEqual({ checked: 1, rescheduled: 0, missed: 0 });
    expect(added).toHaveLength(0);
  });

  it('replaces a job left with an old time (it would be skipped as stale)', async () => {
    const r = pending('r1', at(3600_000));
    const { service, added } = setup([r], {
      'reminder-r1': { state: 'delayed', data: { reminderId: 'r1', remindAt: at(60_000).toISOString() } },
    });
    expect((await service.reconcile(NOW)).rescheduled).toBe(1);
    expect(added[0].data.remindAt).toBe(r.remindAt.toISOString());
  });

  it('replaces a job that already completed or failed while the reminder is still pending', async () => {
    const r = pending('r1', at(3600_000));
    const { service } = setup([r], {
      'reminder-r1': { state: 'completed', data: { reminderId: 'r1', remindAt: r.remindAt.toISOString() } },
    });
    expect((await service.reconcile(NOW)).rescheduled).toBe(1);
  });

  it('fires a reminder that is already due (a little late beats never)', async () => {
    const { service, added } = setup([pending('r1', at(-30 * 60_000))]);
    await service.reconcile(NOW);
    expect(added[0].delay).toBe(0);
  });

  it('marks a reminder failed when it is far too late to send', async () => {
    const { service, added, reminders } = setup([pending('r1', at(-MAX_LATE_MS - 60_000))]);
    expect(await service.reconcile(NOW)).toEqual({ checked: 1, rescheduled: 0, missed: 1 });
    expect(added).toHaveLength(0);
    expect(reminders[0].status).toBe('failed');
  });

  it('never sends "meeting starting soon" once the meeting has started', async () => {
    const { service, reminders } = setup([
      pending('r1', at(-MEETING_REMINDER_MAX_LATE_MS - 60_000), 'meeting_upcoming'),
    ]);
    expect((await service.reconcile(NOW)).missed).toBe(1);
    expect(reminders[0].status).toBe('failed');
  });

  it('skips a reminder that was sent or cancelled while the check was running', async () => {
    const r = pending('r1', at(3600_000));
    const { service, added, repo } = setup([r]);
    repo.findById.mockResolvedValueOnce({ ...r, status: 'sent' });
    expect((await service.reconcile(NOW)).rescheduled).toBe(0);
    expect(added).toHaveLength(0);
  });

  it('carries on with the others when one reminder fails', async () => {
    const { service, repo } = setup([pending('r1', at(3600_000)), pending('r2', at(3600_000))]);
    repo.findById.mockRejectedValueOnce(new Error('db blip'));
    expect(await service.reconcile(NOW)).toEqual({ checked: 2, rescheduled: 1, missed: 0 });
  });
});
