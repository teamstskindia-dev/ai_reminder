import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../config/app-config';
import { AppException } from '../../common/errors/app.exception';
import { securityLog } from '../../common/logging/security-log';
import { safeEqual, sha256 } from '../../common/utils/crypto.util';
import { MailService } from '../../infra/mail/mail.service';
import { incrWithTtl } from '../../infra/redis/redis-counter';
import { REDIS, RedisKeys } from '../../infra/redis/redis.constants';
import { SettingsService } from '../content/settings.service';
import { UsersRepository } from '../users/users.repository';

const CODE_TTL_SECONDS = 10 * 60;
const HOUR_SECONDS = 3600;
/** Guesses one client may make against the current code. Going over blocks only that client. */
const MAX_ATTEMPTS = 5;
/**
 * Guesses for one address per hour from all clients together. Going over deletes the code. It is not reset
 * by a new code, so brute force stays at most 15 guesses an hour out of a million codes.
 */
const MAX_ATTEMPTS_PER_HOUR = 15;
/** Codes one client may ask for per address per hour. */
const MAX_CODES_PER_HOUR = 5;
/** Codes per address per hour from all clients together (stops one person from using up another's codes). */
const MAX_CODES_PER_HOUR_TOTAL = 15;

/** The stored value is the code hash. Codes issued before attempts moved to their own key were `{ hash, attempts }`. */
function storedHash(raw: string): string | null {
  if (!raw.startsWith('{')) return raw;
  try {
    const hash = (JSON.parse(raw) as { hash?: unknown }).hash;
    return typeof hash === 'string' ? hash : null;
  } catch {
    return null;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 2)}***@${domain ?? ''}`;
}

/**
 * Passwordless email sign-in (user-flow §02 "Sign up with … email"): a 6-digit code, valid for 10 minutes,
 * single use. Only a hash is stored. Without SMTP (development) the code is written to the API log instead.
 *
 * Limits are per client address (IP) so that someone who only knows the email cannot lock its owner out:
 * a client gets 5 guesses per code and 5 codes per hour; wrong guesses from one client never delete the
 * code another client is waiting for. Overall caps per address (15 guesses and 15 codes an hour, from all
 * clients) still bound brute force and email spam.
 *
 * Attempts are counted atomically *before* the comparison, so parallel guesses cannot get past the limit, and
 * a code is consumed by whichever request deletes it first, so it signs in exactly once.
 */
@Injectable()
export class EmailAuthService {
  private readonly logger = new Logger(EmailAuthService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
    private readonly users: UsersRepository,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private hash(email: string, code: string): string {
    return sha256(`${email}:${code}:${this.config.encryptionKey.toString('base64')}`);
  }

  async start(rawEmail: string, clientIp: string | null = null): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const id = sha256(email);
    const ip = sha256(clientIp ?? 'unknown');
    const codeKey = RedisKeys.emailCode(id);

    // A test account (admin panel → Test accounts) gets its fixed code and no email. The hourly code limits
    // exist to stop email spam, so they are skipped; verify() treats the code like any other, so the guess
    // limits (5 per client, 15 an hour for the address) and single use still apply.
    const testAccount = (await this.settings.get('testAccounts')).accounts.find((a) => a.email === email);
    if (testAccount) {
      await this.redis.set(codeKey, this.hash(email, testAccount.code), 'EX', CODE_TTL_SECONDS);
      await this.redis.del(RedisKeys.emailCodeAttemptsIp(id, ip));
      return;
    }

    const rateIpKey = RedisKeys.emailCodeRateIp(id, ip);
    const sentByClient = await incrWithTtl(this.redis, rateIpKey, HOUR_SECONDS);
    if (sentByClient > MAX_CODES_PER_HOUR) {
      await this.redis.decr(rateIpKey);
      throw AppException.rateLimited('Too many codes requested. Try again in an hour.', HOUR_SECONDS);
    }
    const rateKey = RedisKeys.emailCodeRate(id);
    const sentTotal = await incrWithTtl(this.redis, rateKey, HOUR_SECONDS);
    if (sentTotal > MAX_CODES_PER_HOUR_TOTAL) {
      await this.redis.decr(rateKey);
      await this.redis.decr(rateIpKey);
      throw AppException.rateLimited('Too many codes requested. Try again in an hour.', HOUR_SECONDS);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.redis.set(codeKey, this.hash(email, code), 'EX', CODE_TTL_SECONDS);
    // The asking client gets a fresh set of guesses for the new code (the hourly total stays).
    await this.redis.del(RedisKeys.emailCodeAttemptsIp(id, ip));

    /** Nothing reached the user: forget the code and give the hourly allowances back. */
    const release = async () => {
      await this.redis.del(codeKey);
      await this.redis.decr(rateKey);
      await this.redis.decr(rateIpKey);
    };

    const [notif, branding] = await Promise.all([this.settings.get('notifications'), this.settings.get('branding')]);
    if (!this.mail.configured || !notif.emailEnabled) {
      if (this.config.isProduction) {
        await release();
        throw AppException.upstream('smtp', undefined, 'Email sign-in is not available right now. Use Google instead.');
      }
      // Development only: there is no mail server, so the code goes to the API log.
      this.logger.warn(`[dev] Sign-in code for ${maskEmail(email)}: ${code} (configure SMTP to email it)`);
      return;
    }
    try {
      await this.mail.send({
        to: email,
        subject: `${code} is your ${branding.appName} sign-in code`,
        markdown: `Your ${branding.appName} sign-in code is:\n\n## ${code}\n\nIt expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
        text: `Your ${branding.appName} sign-in code is ${code}. It expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
        fromName: notif.fromName,
        fromEmail: notif.fromEmail,
      });
    } catch (err) {
      await release().catch(() => undefined);
      throw err;
    }
  }

  /** Checks the code and returns the (possibly new) user. */
  async verify(
    rawEmail: string,
    code: string,
    clientIp: string | null = null,
  ): Promise<{ userId: string; isNewUser: boolean }> {
    const email = normalizeEmail(rawEmail);
    const id = sha256(email);
    const ip = sha256(clientIp ?? 'unknown');
    const key = RedisKeys.emailCode(id);
    const attemptsIpKey = RedisKeys.emailCodeAttemptsIp(id, ip);
    const attemptsKey = RedisKeys.emailCodeAttempts(id);
    const tooMany = () => AppException.unauthorized('Too many wrong codes. Ask for a new one.');

    // Count first, so parallel guesses cannot get past a limit. This client's own limit is checked before the
    // address total is touched: a blocked client cannot keep raising the total and so delete the owner's code.
    const attempts = await incrWithTtl(this.redis, attemptsIpKey, CODE_TTL_SECONDS);
    if (attempts > MAX_ATTEMPTS) throw tooMany();
    const attemptsTotal = await incrWithTtl(this.redis, attemptsKey, HOUR_SECONDS);
    if (attemptsTotal > MAX_ATTEMPTS_PER_HOUR) {
      await this.redis.del(key);
      securityLog('email_code_locked', { attemptsTotal });
      throw tooMany();
    }
    const raw = await this.redis.get(key);
    const hash = raw ? storedHash(raw) : null;
    if (!hash) throw AppException.unauthorized('This code has expired. Ask for a new one.');
    if (!safeEqual(hash, this.hash(email, code))) {
      securityLog('email_code_failed', { attempts, attemptsTotal });
      if (attempts >= MAX_ATTEMPTS) throw tooMany();
      throw AppException.unauthorized("That code isn't right. Check the email and try again.");
    }
    // Single use: only the request that actually deletes the code signs in.
    if ((await this.redis.del(key)) !== 1) {
      throw AppException.unauthorized('This code has already been used. Ask for a new one.');
    }
    await this.redis.del(attemptsIpKey, attemptsKey);

    const now = new Date();
    const existing = await this.users.findByEmail(email);
    if (existing) {
      if (existing.status === 'suspended') throw AppException.forbidden('Your account is suspended');
      await this.users.update(existing.id, { lastLoginAt: now });
      return { userId: existing.id, isNewUser: false };
    }

    const features = await this.settings.get('features');
    if (!features.signupsEnabled) throw AppException.forbidden('New sign-ups are paused right now.');
    const [bot, notifications, planId] = await Promise.all([
      this.settings.get('bot'),
      this.settings.get('notifications'),
      this.users.defaultPlanId(),
    ]);
    const user = await this.users.createWithSettings(
      { email, planId, lastLoginAt: now },
      { autoJoin: bot.autoJoinDefault, meetingReminderMinutes: notifications.defaultMeetingReminderMinutes },
    );
    return { userId: user.id, isNewUser: true };
  }
}
