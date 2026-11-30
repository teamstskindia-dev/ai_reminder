import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { CompanionContextService } from '../companion/companion-context.service';
import type { ConnectionsService } from '../connections/connections.service';
import type { DeliveryService } from '../notifications/delivery.service';
import { fetchEmail, fetchNew, type RawEmail } from './email-providers';
import { EmailSyncService, MAX_TRIAGE_ATTEMPTS, retryDelayMs } from './email-sync.service';
import type { EmailTriageService, Triage } from './email-triage.service';

// The real MailService pulls in ESM-only `marked`; nothing here sends mail.
jest.mock('../../infra/mail/mail.service', () => ({ MailService: class {} }));
// Pulls in ESM-only `expo-server-sdk`; the tests pass their own delivery double.
jest.mock('../notifications/delivery.service', () => ({ DeliveryService: class {} }));
jest.mock('../../infra/redis/redis-counter', () => ({ incrWithTtl: jest.fn(() => Promise.resolve(1)) }));
jest.mock('./email-providers', () => ({
  ...jest.requireActual<typeof import('./email-providers')>('./email-providers'),
  fetchNew: jest.fn(),
  fetchEmail: jest.fn(),
}));

const fetchNewMock = fetchNew as jest.MockedFunction<typeof fetchNew>;
const fetchEmailMock = fetchEmail as jest.MockedFunction<typeof fetchEmail>;

const raw = (id: string, minutesAgo = 5): RawEmail => ({
  id,
  threadId: null,
  fromName: 'Ravi',
  fromEmail: 'ravi@client.com',
  subject: 'Contract',
  text: 'See attached.',
  receivedAt: new Date(Date.now() - minutesAgo * 60_000),
  labels: [],
});
const URGENT: Triage = {
  category: 'urgent',
  summary: 'Signed contract needed by 5 pm',
  why: 'Deal closes today',
  detected: [],
};

type Row = Record<string, unknown> & { id: string; providerMessageId: string };

function setup(opts: { cursor?: string | null } = {}) {
  const rows: Row[] = [];
  const account = {
    id: 'acc-1',
    userId: 'user-1',
    provider: 'gmail',
    kind: 'email',
    status: 'connected',
    accountLabel: 'me@example.com',
    syncCursor: opts.cursor === undefined ? 'c1' : opts.cursor,
  };
  const cursors: (string | null)[] = [];
  const matches = (r: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'in' in v) return (v as { in: unknown[] }).in.includes(r[k]);
      if (v && typeof v === 'object' && 'lt' in v) return (r[k] as Date) < (v as { lt: Date }).lt;
      return r[k] === v;
    });
  const prisma = {
    connectedAccount: {
      findUnique: jest.fn(() => Promise.resolve({ ...account })),
      update: jest.fn(({ data }: { data: { syncCursor: string | null } }) => {
        cursors.push(data.syncCursor);
        account.syncCursor = data.syncCursor;
        return Promise.resolve(account);
      }),
    },
    user: { findUnique: jest.fn(() => Promise.resolve({ email: 'me@example.com' })) },
    emailMessage: {
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        // Copies, like Prisma: later updates must not change rows already read.
        Promise.resolve(rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
      ),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const row = {
          ...data,
          id: `row-${rows.length + 1}`,
          alertedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as Row;
        rows.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((r) => r.id === where.id) as Row;
        for (const [k, v] of Object.entries(data)) {
          row[k] = v && typeof v === 'object' && 'increment' in v ? (row[k] as number) + 1 : v;
        }
        row.updatedAt = new Date();
        return Promise.resolve(row);
      }),
      updateMany: jest.fn(({ where, data }: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => {
        rows.filter((r) => where.id.in.includes(r.id)).forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: 1 });
      }),
      deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
    },
  };
  const triage = {
    triage: jest.fn<Promise<(Triage | null)[]>, [unknown, RawEmail[]]>(),
    fallback: jest.fn(() => ({ category: 'fyi', summary: 'Contract', why: null, detected: [] })),
  };
  const context = {
    user: jest.fn(() =>
      Promise.resolve({
        name: 'Me',
        timezone: 'Asia/Kolkata',
        settings: { vipSenders: [], mutedSenders: [], emailAlerts: true },
      }),
    ),
    profileText: jest.fn(() => ''),
  };
  const delivery = { deliver: jest.fn(() => Promise.resolve({ push: 'sent' })) };
  const connections = { withToken: jest.fn((_a: unknown, fn: (t: string) => unknown) => fn('tok')) };
  const service = new EmailSyncService(
    prisma as unknown as PrismaService,
    connections as unknown as ConnectionsService,
    triage as unknown as EmailTriageService,
    context as unknown as CompanionContextService,
    delivery as unknown as DeliveryService,
    {} as Redis,
    {} as Queue,
  );
  /** Pretends the row was stored, and last tried, `ms` ago. */
  const age = (row: Row, ms: number) => {
    row.createdAt = new Date(Date.now() - ms);
    row.updatedAt = new Date(Date.now() - ms);
  };
  return { service, rows, triage, delivery, cursors, age };
}

describe('EmailSyncService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());
  afterEach(() => {
    fetchNewMock.mockReset();
    fetchEmailMock.mockReset();
  });

  it('keeps an email the AI could not check as "not checked yet", then re-checks it and alerts if urgent', async () => {
    const { service, rows, triage, delivery, age } = setup();
    // Sync 1: the AI is down.
    fetchNewMock.mockResolvedValueOnce({ emails: [raw('m1')], cursor: 'c2', more: false });
    triage.triage.mockResolvedValueOnce([null]);
    await service.sync('acc-1');
    expect(rows[0]).toMatchObject({ triageStatus: 'unchecked', triageAttempts: 1, category: 'fyi' });
    expect(delivery.deliver).not.toHaveBeenCalled();

    // Sync 2, a while later: the AI is back and says urgent.
    age(rows[0], retryDelayMs(1) + 1000);
    fetchNewMock.mockResolvedValueOnce({ emails: [], cursor: 'c2', more: false });
    fetchEmailMock.mockResolvedValueOnce(raw('m1', 10));
    triage.triage.mockResolvedValueOnce([URGENT]);
    const res = await service.sync('acc-1');
    expect(rows[0]).toMatchObject({ triageStatus: 'checked', category: 'urgent', triageAttempts: 2 });
    expect(res).toMatchObject({ rechecked: 1, alerted: 1 });
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(rows[0].alertedAt).toBeInstanceOf(Date);
  });

  it('waits between attempts instead of asking the AI on every sync', async () => {
    const { service, rows, triage } = setup();
    fetchNewMock.mockResolvedValue({ emails: [], cursor: 'c1', more: false });
    fetchNewMock.mockResolvedValueOnce({ emails: [raw('m1')], cursor: 'c2', more: false });
    triage.triage.mockResolvedValueOnce([null]);
    await service.sync('acc-1');
    rows[0].createdAt = new Date(Date.now() - 1000); // stored by an earlier sync, but tried just now
    await service.sync('acc-1');
    expect(fetchEmailMock).not.toHaveBeenCalled();
    expect(triage.triage).toHaveBeenCalledTimes(1);
  });

  it('counts a failed re-check and gives up after the limit, keeping the rules’ guess', async () => {
    const { service, rows, triage, age } = setup();
    fetchNewMock.mockResolvedValue({ emails: [], cursor: 'c1', more: false });
    fetchNewMock.mockResolvedValueOnce({ emails: [raw('m1')], cursor: 'c2', more: false });
    triage.triage.mockResolvedValue([null]);
    await service.sync('acc-1');

    age(rows[0], retryDelayMs(1) + 1000);
    fetchEmailMock.mockResolvedValue(raw('m1'));
    await service.sync('acc-1');
    expect(rows[0]).toMatchObject({ triageStatus: 'unchecked', triageAttempts: 2 });

    rows[0].triageAttempts = MAX_TRIAGE_ATTEMPTS;
    await service.sync('acc-1');
    expect(rows[0]).toMatchObject({ triageStatus: 'gave_up', category: 'fyi' });
  });

  it('never alerts on emails read during the first sync, even once re-checked', async () => {
    const { service, rows, triage, delivery, age } = setup({ cursor: null });
    fetchNewMock.mockResolvedValueOnce({ emails: [raw('m1')], cursor: 'c2', more: false });
    triage.triage.mockResolvedValueOnce([null]);
    await service.sync('acc-1');
    expect(rows[0].triageStatus).toBe('unchecked_quiet');

    age(rows[0], retryDelayMs(1) + 1000);
    fetchNewMock.mockResolvedValueOnce({ emails: [], cursor: 'c2', more: false });
    fetchEmailMock.mockResolvedValueOnce(raw('m1'));
    triage.triage.mockResolvedValueOnce([URGENT]);
    await service.sync('acc-1');
    expect(rows[0]).toMatchObject({ triageStatus: 'checked', category: 'urgent' });
    expect(delivery.deliver).not.toHaveBeenCalled();
  });

  it('keeps reading batch after batch until every new email is in, saving the cursor after each', async () => {
    const { service, rows, triage, cursors } = setup();
    triage.triage.mockImplementation((_u, emails) => Promise.resolve(emails.map(() => URGENT)));
    fetchNewMock
      .mockResolvedValueOnce({ emails: [raw('m1'), raw('m2')], cursor: 'c2', more: true })
      .mockResolvedValueOnce({ emails: [raw('m3')], cursor: 'c3', more: true })
      .mockResolvedValueOnce({ emails: [raw('m4')], cursor: 'c4', more: false });
    const res = await service.sync('acc-1');
    expect(rows.map((r) => r.providerMessageId)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(cursors).toEqual(['c2', 'c3', 'c4']);
    expect(fetchNewMock.mock.calls.map((c) => c[2])).toEqual(['c1', 'c2', 'c3']);
    expect(res).toMatchObject({ stored: 4, batches: 3 });
  });

  it('stops when the provider reports more but the cursor did not move', async () => {
    const { service } = setup();
    fetchNewMock.mockResolvedValue({ emails: [], cursor: 'c1', more: true });
    const res = await service.sync('acc-1');
    expect(res.batches).toBe(1);
  });
});
