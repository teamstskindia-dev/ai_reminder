import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { causeChain } from '../../common/errors/app.exception';
import type { EmailProvider } from '../../common/types/api.types';
import { safeTimeZone } from '../../common/utils/time.util';
import type { ConnectedAccountRow, EmailMessageRow } from '../../infra/prisma/models';
import { Prisma } from '../../infra/prisma/models';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { upsertJob } from '../../infra/queue/job-utils';
import { EmailBundleJob, EmailSyncJob, JOB, JobId, QUEUE } from '../../infra/queue/queue.constants';
import { incrWithTtl } from '../../infra/redis/redis-counter';
import { REDIS, RedisKeys } from '../../infra/redis/redis.constants';
import { CompanionContextService } from '../companion/companion-context.service';
import { ConnectionsService, ReconnectRequiredError } from '../connections/connections.service';
import { PROVIDER_NAME } from '../connections/oauth-providers';
import { DeliveryService } from '../notifications/delivery.service';
import { nextHour } from '../notifications/notification-policy';
import { fetchEmail, fetchNew, type FetchResult, type RawEmail } from './email-providers';
import { EmailTriageService, type Triage, type TriageInput } from './email-triage.service';
import { ruleCategory, senderMatches } from './email.util';

const PAGE = 200;
/** Inbox flood: at most this many important-email pushes per hour; the rest come as one. */
export const EMAIL_PUSHES_PER_HOUR = 3;
/** Only fresh mail is pushed (the first sync reads the last day but never alerts on it). */
const ALERT_MAX_AGE_MS = 3 * 3600_000;
/** What the friend keeps from email is pruned after this. */
const RETENTION_DAYS = 30;
/** One sync reads batch after batch until the inbox is caught up, at most this many batches per run. */
export const MAX_BATCHES_PER_SYNC = 20;

// ---- emails the AI could not check yet ----
/** Unchecked emails asked about again per sync. */
const RETRY_PER_SYNC = 25;
/** The AI is asked about one email at most this many times... */
export const MAX_TRIAGE_ATTEMPTS = 10;
/** ...and only while the email is this young; after that the rules' guess stays ("gave up"). */
export const RETRY_MAX_AGE_MS = 24 * 3600_000;
/** Wait between attempts: 5 min, 10, 20, 40, 80, then every 2 hours, so an AI outage is not hammered. */
export function retryDelayMs(attempts: number): number {
  return Math.min(5 * 60_000 * 2 ** Math.max(0, attempts - 1), 2 * 3600_000);
}

type Ruled = ReturnType<typeof ruleCategory>;

/** What is kept from one email once it is sorted (by the AI, or by the rules while it is not checked). */
export function classify(
  e: RawEmail,
  rule: Ruled,
  t: Triage | null,
  vip: string[],
): Pick<Prisma.EmailMessageUncheckedCreateInput, 'subject' | 'summary' | 'why' | 'category' | 'status' | 'detected'> {
  const isVip = senderMatches(vip, e.fromEmail);
  let category = rule === 'sensitive' ? 'sensitive' : (t?.category ?? rule ?? 'fyi');
  // Muted senders never alert; VIPs always do (unless it is phishing).
  if (rule === 'fyi' && (category === 'urgent' || category === 'needs_reply')) category = 'fyi';
  if (isVip && category !== 'phishing' && category !== 'sensitive') category = 'urgent';
  const sensitive = category === 'sensitive';
  return {
    subject: sensitive ? null : (e.subject?.slice(0, 300) ?? null),
    summary: sensitive ? null : (t?.summary ?? null),
    why: sensitive
      ? 'Codes, passwords and statements are never kept'
      : category === 'phishing'
        ? 'Looks like phishing: don’t open links or attachments'
        : (t?.why ?? (isVip ? 'From someone you always want to hear from' : null)),
    category,
    status: category === 'promotion' ? 'dismissed' : 'new',
    detected: (sensitive ? [] : (t?.detected ?? [])) as unknown as Prisma.InputJsonValue,
  };
}

/**
 * Reads connected inboxes every few minutes (user-flow §07): new emails are sorted by the AI, kept as a
 * one-line summary (never the body; sensitive mail keeps nothing), and only urgent or VIP mail is pushed,
 * respecting quiet hours, muted senders and an hourly cap so an inbox flood becomes one push.
 *
 * Nothing is skipped: a sync keeps reading batch after batch until every new email is in (a busy inbox, or
 * a backlog after the worker was down), and an email the AI could not check (service down or erroring) is
 * kept as "not checked yet" and asked about again on later syncs, so an urgent one still alerts.
 */
@Injectable()
export class EmailSyncService {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: ConnectionsService,
    private readonly triage: EmailTriageService,
    private readonly context: CompanionContextService,
    private readonly delivery: DeliveryService,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(QUEUE.INTEGRATIONS) private readonly queue: Queue,
  ) {}

  /** Repeatable tick: one sync job per connected inbox. */
  async poll(): Promise<{ queued: number }> {
    let cursor: string | null = null;
    let queued = 0;
    for (;;) {
      const page: { id: string }[] = await this.prisma.connectedAccount.findMany({
        where: {
          kind: 'email',
          status: 'connected',
          user: { status: 'active' },
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      for (const a of page) {
        const res = await upsertJob<EmailSyncJob>(
          this.queue,
          JOB.EMAIL_SYNC,
          { accountId: a.id },
          { jobId: JobId.emailSync(a.id) },
          'keep',
        );
        if (res.added) queued++;
      }
      if (page.length < PAGE) break;
      cursor = page[page.length - 1].id;
    }
    return { queued };
  }

  async sync(
    accountId: string,
  ): Promise<{ fetched: number; stored: number; alerted: number; rechecked: number; batches: number }> {
    const none = { fetched: 0, stored: 0, alerted: 0, rechecked: 0, batches: 0 };
    const account = await this.prisma.connectedAccount.findUnique({ where: { id: accountId } });
    if (!account || account.status !== 'connected' || account.kind !== 'email') return none;
    const provider = account.provider as EmailProvider;
    const firstSync = !account.syncCursor;
    const startedAt = new Date();

    let cursor = account.syncCursor;
    let fetchedCount = 0;
    let batches = 0;
    const stored: EmailMessageRow[] = [];
    while (batches < MAX_BATCHES_PER_SYNC) {
      let fetched: FetchResult;
      try {
        fetched = await this.connections.withToken(account, (token) => fetchNew(provider, token, cursor));
      } catch (err) {
        if (err instanceof ReconnectRequiredError) {
          if (!batches) return none;
          break;
        }
        throw err;
      }
      batches++;
      fetchedCount += fetched.emails.length;

      const known = new Set(
        (
          await this.prisma.emailMessage.findMany({
            where: { accountId, providerMessageId: { in: fetched.emails.map((e) => e.id) } },
            select: { providerMessageId: true },
          })
        ).map((r) => r.providerMessageId),
      );
      const fresh = fetched.emails.filter((e) => !known.has(e.id));
      if (fresh.length) stored.push(...(await this.store(account, fresh, firstSync)));

      // Saved after each batch: if the job dies half-way, the next sync carries on from here.
      await this.prisma.connectedAccount.update({
        where: { id: accountId },
        data: { syncCursor: fetched.cursor, lastSyncedAt: new Date(), lastError: null },
      });
      const advanced = fetched.cursor !== cursor;
      cursor = fetched.cursor;
      if (!fetched.more || !advanced) break;
    }
    if (batches === MAX_BATCHES_PER_SYNC) {
      this.logger.log({ provider, batches }, 'email backlog: continuing on the next sync');
    }

    await this.prisma.emailMessage.deleteMany({
      where: { accountId, receivedAt: { lt: new Date(Date.now() - RETENTION_DAYS * 86_400_000) } },
    });

    let alerted = firstSync ? 0 : await this.alert(account, stored);
    const retry = await this.recheckUnchecked(account, startedAt);
    alerted += retry.alerted;
    if (stored.length || retry.rechecked) {
      this.logger.log(
        { provider, stored: stored.length, rechecked: retry.rechecked, alerted, batches },
        'emails synced',
      );
    }
    return { fetched: fetchedCount, stored: stored.length, alerted, rechecked: retry.rechecked, batches };
  }

  private async triageInput(account: ConnectedAccountRow) {
    const user = await this.context.user(account.userId);
    if (!user) return null;
    const owner = await this.prisma.user.findUnique({ where: { id: account.userId }, select: { email: true } });
    const input: TriageInput = {
      userName: user.name ?? 'the user',
      userEmail: account.accountLabel ?? owner?.email ?? '',
      profile: this.context.profileText(user),
      timezone: safeTimeZone(user.timezone),
      vip: user.settings.vipSenders,
      muted: user.settings.mutedSenders,
    };
    return input;
  }

  /** Asks the AI, never throwing: an email it could not check comes back as null. */
  private async askAi(input: TriageInput, emails: RawEmail[]): Promise<(Triage | null)[]> {
    if (!emails.length) return [];
    try {
      return await this.triage.triage(input, emails);
    } catch (err) {
      this.logger.warn({ causes: causeChain(err) }, 'email triage failed');
      return emails.map(() => null);
    }
  }

  private async store(
    account: ConnectedAccountRow,
    emails: RawEmail[],
    firstSync: boolean,
  ): Promise<EmailMessageRow[]> {
    const input = await this.triageInput(account);
    if (!input) return [];
    const { vip, muted } = input;

    const ruled = emails.map((e) =>
      ruleCategory({ fromEmail: e.fromEmail, subject: e.subject, text: e.text, labels: e.labels, vip, muted }),
    );
    const toAsk = emails.filter((_, i) => ruled[i] === null || ruled[i] === 'fyi');
    const answers = await this.askAi(input, toAsk);
    const byId = new Map(toAsk.map((e, i) => [e.id, answers[i] ?? null]));

    const rows: Prisma.EmailMessageUncheckedCreateInput[] = emails.map((e, i) => {
      const asked = byId.has(e.id);
      const answer = byId.get(e.id) ?? null;
      // Not checked by the AI: keep the rules' guess for now and ask again later (never "fyi" for good).
      const unchecked = asked && !answer;
      return {
        userId: account.userId,
        accountId: account.id,
        providerMessageId: e.id,
        providerThreadId: e.threadId,
        fromName: e.fromName?.slice(0, 200) ?? null,
        fromEmail: e.fromEmail?.slice(0, 320) ?? null,
        ...classify(e, ruled[i], answer ?? (unchecked ? this.triage.fallback(e) : null), vip),
        receivedAt: e.receivedAt,
        triageStatus: unchecked ? (firstSync ? 'unchecked_quiet' : 'unchecked') : 'checked',
        triageAttempts: asked ? 1 : 0,
      };
    });

    const created: EmailMessageRow[] = [];
    for (const data of rows) {
      try {
        created.push(await this.prisma.emailMessage.create({ data }));
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue; // raced
        throw err;
      }
    }
    const unchecked = rows.filter((r) => r.triageStatus !== 'checked').length;
    if (unchecked) this.logger.warn({ unchecked }, 'emails kept as not checked yet; the AI is asked again later');
    return created;
  }

  /**
   * Emails the AI could not check (stored before this sync started) are read again from the mailbox (the
   * body is never stored) and sent to the AI, with a growing wait between attempts. Once checked, an urgent
   * one alerts as it would have at first. Too old or tried too often: the rules' guess stays ("gave_up").
   * Never throws, so a mailbox or AI hiccup here cannot fail the sync.
   */
  async recheckUnchecked(account: ConnectedAccountRow, before: Date): Promise<{ rechecked: number; alerted: number }> {
    const none = { rechecked: 0, alerted: 0 };
    try {
      const candidates = await this.prisma.emailMessage.findMany({
        where: {
          accountId: account.id,
          triageStatus: { in: ['unchecked', 'unchecked_quiet'] },
          createdAt: { lt: before },
        },
        orderBy: { receivedAt: 'asc' },
        take: RETRY_PER_SYNC * 4,
      });
      if (!candidates.length) return none;
      const now = Date.now();
      const expired = candidates.filter(
        (r) => r.triageAttempts >= MAX_TRIAGE_ATTEMPTS || now - r.receivedAt.getTime() > RETRY_MAX_AGE_MS,
      );
      if (expired.length) await this.markGaveUp(expired.map((r) => r.id));
      const due = candidates
        .filter((r) => !expired.includes(r))
        .filter((r) => now - r.updatedAt.getTime() >= retryDelayMs(r.triageAttempts))
        .slice(0, RETRY_PER_SYNC);
      if (!due.length) return none;

      const input = await this.triageInput(account);
      if (!input) return none;
      const provider = account.provider as EmailProvider;
      const found: { row: EmailMessageRow; raw: RawEmail }[] = [];
      const gone: string[] = [];
      await this.connections.withToken(account, async (token) => {
        for (const row of due) {
          const raw = await fetchEmail(provider, token, row.providerMessageId);
          if (raw) found.push({ row, raw });
          else gone.push(row.id);
        }
      });
      // Deleted from the mailbox meanwhile: nothing left to check.
      if (gone.length) await this.markGaveUp(gone);

      const answers = await this.askAi(
        input,
        found.map((f) => f.raw),
      );
      const nowChecked: EmailMessageRow[] = [];
      for (const [i, { row, raw }] of found.entries()) {
        const answer = answers[i] ?? null;
        if (!answer) {
          await this.prisma.emailMessage.update({
            where: { id: row.id },
            data: { triageAttempts: { increment: 1 } },
          });
          continue;
        }
        const rule = ruleCategory({
          fromEmail: raw.fromEmail,
          subject: raw.subject,
          text: raw.text,
          labels: raw.labels,
          vip: input.vip,
          muted: input.muted,
        });
        const fields = classify(raw, rule, answer, input.vip);
        // Read during the first sync ("unchecked_quiet"): sorted now, but never alerted, like the rest of it.
        const mayAlert = row.triageStatus === 'unchecked';
        const keepStatus = row.status !== 'new';
        const updated = await this.prisma.emailMessage.update({
          where: { id: row.id },
          data: {
            ...fields,
            // The user may have acted on it meanwhile (replied, done, dismissed): keep that.
            status: keepStatus ? row.status : fields.status,
            triageStatus: 'checked',
            triageAttempts: { increment: 1 },
          },
        });
        if (mayAlert) nowChecked.push(updated);
      }
      const alerted = await this.alert(account, nowChecked, { rechecked: true });
      return { rechecked: found.length, alerted };
    } catch (err) {
      if (!(err instanceof ReconnectRequiredError)) {
        this.logger.warn({ causes: causeChain(err) }, 'could not re-check unchecked emails; next sync tries again');
      }
      return none;
    }
  }

  private async markGaveUp(ids: string[]): Promise<void> {
    await this.prisma.emailMessage.updateMany({ where: { id: { in: ids } }, data: { triageStatus: 'gave_up' } });
  }

  /**
   * Pushes urgent mail (and VIPs) while the user has email alerts on; an inbox flood becomes one push.
   * A re-checked email alerts if it was fresh when first read (it would have alerted then, had the AI been
   * up) and is still under a day old.
   */
  private async alert(
    account: ConnectedAccountRow,
    rows: EmailMessageRow[],
    opts: { rechecked?: boolean } = {},
  ): Promise<number> {
    if (!rows.length) return 0;
    const user = await this.context.user(account.userId);
    if (!user || !user.settings.emailAlerts) return 0;
    const now = Date.now();
    const fresh = (r: EmailMessageRow) =>
      opts.rechecked
        ? r.createdAt.getTime() - r.receivedAt.getTime() < ALERT_MAX_AGE_MS &&
          now - r.receivedAt.getTime() < RETRY_MAX_AGE_MS
        : now - r.receivedAt.getTime() < ALERT_MAX_AGE_MS;
    const urgent = rows
      .filter((r) => r.category === 'urgent' && !r.alertedAt && fresh(r))
      .filter((r) => !senderMatches(user.settings.mutedSenders, r.fromEmail));
    let alerted = 0;
    const hourKey = new Date().toISOString().slice(0, 13).replace(/\D/g, '');
    for (const r of urgent) {
      const isVip = senderMatches(user.settings.vipSenders, r.fromEmail);
      const countKey = RedisKeys.emailPushes(account.userId, hourKey);
      const count = await incrWithTtl(this.redis, countKey, 2 * 3600);
      if (count > EMAIL_PUSHES_PER_HOUR && !isVip) {
        await this.queueBundle(account.userId, hourKey);
        continue;
      }
      const sender = r.fromName ?? r.fromEmail ?? PROVIDER_NAME[account.provider as EmailProvider];
      const vars = {
        title: `${isVip ? '⭐ ' : ''}${sender}: ${r.subject ?? 'Important email'}`.slice(0, 200),
        body:
          [r.summary, r.why ? `Why it matters: ${r.why}` : null].filter(Boolean).join(' · ') ||
          'Tap to read the summary.',
      };
      const res = await this.delivery.deliver({
        userId: account.userId,
        type: 'email_important',
        templateKey: 'email_important',
        vars,
        fallback: vars,
        breakThrough: isVip,
        data: { emailId: r.id, url: `/email/${r.id}` },
      });
      await this.prisma.emailMessage.update({
        where: { id: r.id },
        data: {
          // Keep what the user already did with it (a re-checked email may have been answered meanwhile).
          ...(r.status === 'new' ? { status: res.push === 'hold' ? 'held' : 'alerted' } : {}),
          alertedAt: new Date(),
        },
      });
      alerted++;
    }
    return alerted;
  }

  private async queueBundle(userId: string, hourKey: string): Promise<void> {
    const heldKey = RedisKeys.emailHeld(userId, hourKey);
    await incrWithTtl(this.redis, heldKey, 3 * 3600);
    const release = nextHour(new Date());
    await upsertJob<EmailBundleJob>(
      this.queue,
      JOB.EMAIL_BUNDLE,
      { userId, hourKey },
      { jobId: JobId.emailBundle(userId, hourKey), delay: Math.max(0, release.getTime() - Date.now()) },
      'keep',
    );
  }

  /** Worker: "N more important emails" for the ones over the hourly cap. */
  async sendBundle(job: EmailBundleJob): Promise<'sent' | 'skipped'> {
    const count = Number(await this.redis.getdel(RedisKeys.emailHeld(job.userId, job.hourKey))) || 0;
    if (!count) return 'skipped';
    const vars = {
      title: `${count} more important email${count === 1 ? '' : 's'}`,
      body: 'Your inbox got busy. Tap to see what needs you.',
    };
    await this.delivery.deliver({
      userId: job.userId,
      type: 'email_bundle',
      templateKey: 'email_bundle',
      vars,
      fallback: vars,
      data: { url: '/emails' },
    });
    return 'sent';
  }
}
