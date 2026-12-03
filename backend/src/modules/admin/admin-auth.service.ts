import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { compare, hash } from 'bcryptjs';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../config/app-config';
import { AppException } from '../../common/errors/app.exception';
import type { ClientContext } from '../../common/http/request.types';
import { securityLog } from '../../common/logging/security-log';
import type { AdminRole, AdminUser, AuthTokens } from '../../common/types/api.types';
import { randomBytes } from 'node:crypto';
import { decryptString, encryptString, sha256 } from '../../common/utils/crypto.util';
import { base32Encode, generateTotpSecret, otpauthUrl, verifyTotp } from '../../common/utils/totp';
import type { AdminRow } from '../../infra/prisma/models';
import { incrWithTtl } from '../../infra/redis/redis-counter';
import { REDIS, RedisKeys } from '../../infra/redis/redis.constants';
import { AdminsRepository } from '../auth/admins.repository';
import { RefreshSessionService } from '../auth/refresh-session.service';
import { TokenService } from '../auth/token.service';
import { UpdateAdminMeDto } from './dto/admin.dto';
import { LoginThrottle, ThrottleStore } from './login-throttle';

export const BCRYPT_COST = 12;
/** bcrypt hash of a random string; compared against for unknown emails so timing does not leak existence. */
const DUMMY_HASH = '$2b$12$NCVoZJtAbDLff1h8p/YhjesvLLD/bg/V6UwUU43Gf4I4nEjZr3zdC';

/** `twoFactorRequired` is the panel's ADMIN_REQUIRE_2FA setting (the same for every admin). */
export function toAdminUser(row: AdminRow, twoFactorRequired = false): AdminUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as AdminRole,
    status: row.status as AdminUser['status'],
    avatarUrl: row.avatarUrl,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    twoFactorEnabled: row.totpEnabledAt !== null,
    twoFactorRequired,
    recoveryCodesLeft: row.totpEnabledAt ? row.totpRecoveryHashes.length : 0,
  };
}

/** Name shown in authenticator apps next to the admin's email. */
const TOTP_ISSUER = 'Remi Admin';
/** A used code is remembered for longer than the ±1 step it stays valid. */
const TOTP_USED_TTL_SECONDS = 120;
/** Recovery codes given when two-factor is turned on (or regenerated). */
export const RECOVERY_CODE_COUNT = 10;

const TOTP_CODE_RE = /^\d{3}\s?\d{3}$/;
/** Recovery code as typed: 10 base32 characters, usually shown as `abcde-fghij`. */
const RECOVERY_CODE_RE = /^[a-z2-7]{10}$/;

/** 10 base32 characters (50 bits), shown as `abcde-fghij`. */
function newRecoveryCode(): string {
  const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '');
}

export function hashPassword(password: string): Promise<string> {
  return hash(password, BCRYPT_COST);
}

/** ioredis-backed store for LoginThrottle. */
export function redisThrottleStore(redis: Redis): ThrottleStore {
  return {
    incrWithTtl: (key, ttl) => incrWithTtl(redis, key, ttl),
    async setWithTtl(key, value, ttl) {
      await redis.set(key, value, 'EX', ttl);
    },
    ttl: (key) => redis.ttl(key),
    async del(...keys) {
      if (keys.length) await redis.del(...keys);
    },
  };
}

@Injectable()
export class AdminAuthService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminAuthService.name);
  private readonly throttle: LoginThrottle;

  constructor(
    private readonly admins: AdminsRepository,
    private readonly tokens: TokenService,
    private readonly sessions: RefreshSessionService,
    private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.throttle = new LoginThrottle(redisThrottleStore(redis));
  }

  /** The API view of an admin, with the panel's two-factor requirement. */
  toUser(row: AdminRow): AdminUser {
    return toAdminUser(row, this.config.adminRequireTwoFactor);
  }

  /** Creates the first super_admin from ADMIN_SEED_* when the admins table is empty (API boot). */
  async onApplicationBootstrap(): Promise<void> {
    const { email, password, name } = this.config.adminSeed;
    if (!email || !password) return;
    try {
      if ((await this.admins.count()) > 0) return;
      await this.admins.create({
        email: email.toLowerCase(),
        name,
        passwordHash: await hashPassword(password),
        role: 'super_admin',
      });
      this.logger.log('Seeded the initial super_admin from ADMIN_SEED_EMAIL');
    } catch (err) {
      this.logger.warn({ errName: (err as Error).name }, `Admin seed skipped: ${(err as Error).message}`);
    }
  }

  /**
   * Email + password, then (for an admin with two-factor sign-in) the authenticator code. Without a code the
   * answer is `{ twoFactorRequired: true }` and no tokens; a wrong code counts as a failed sign-in (lockout).
   */
  async login(
    email: string,
    password: string,
    ctx: ClientContext,
    code?: string,
  ): Promise<{ admin: AdminUser; tokens: AuthTokens } | { twoFactorRequired: true }> {
    const ip = ctx.ip ?? 'unknown';
    await this.throttle.assertNotLocked(ip, email);
    const admin = await this.admins.findByEmail(email.trim());
    const ok = await compare(password, admin?.passwordHash ?? DUMMY_HASH);
    if (!admin || !ok || admin.status !== 'active') {
      await this.throttle.recordFailure(ip, email);
      throw AppException.unauthorized('Invalid email or password');
    }
    if (admin.totpEnabledAt) {
      if (!code?.trim()) return { twoFactorRequired: true };
      const passed = TOTP_CODE_RE.test(code.trim())
        ? await this.checkCode(admin, code)
        : await this.useRecoveryCode(admin, code);
      if (!passed) {
        await this.throttle.recordFailure(ip, email);
        securityLog('admin_two_factor_failed', { adminId: admin.id });
        throw AppException.unauthorized(
          "That code isn't right. Use the current code from your authenticator app, or an unused recovery code.",
        );
      }
    }
    await this.throttle.recordSuccess(ip, email);
    const updated = await this.admins.update(admin.id, { lastLoginAt: new Date() });
    return { admin: this.toUser(updated), tokens: await this.issue(updated, ctx) };
  }

  /** Starts two-factor setup: a new secret (stored encrypted, not active until a code confirms it). */
  async setupTwoFactor(admin: AdminRow): Promise<{ secret: string; otpauthUrl: string }> {
    if (admin.totpEnabledAt) throw AppException.conflict('Two-factor sign-in is already on. Turn it off first.');
    const secret = generateTotpSecret();
    await this.admins.update(admin.id, { totpSecretEnc: encryptString(secret, this.config.encryptionKey) });
    return { secret, otpauthUrl: otpauthUrl(TOTP_ISSUER, admin.email, secret) };
  }

  /**
   * Turns two-factor sign-in on once the first code from the app matches the pending secret. Returns the
   * recovery codes: this is the only time they are shown (only their hashes are kept).
   */
  async enableTwoFactor(admin: AdminRow, code: string): Promise<{ admin: AdminUser; recoveryCodes: string[] }> {
    if (admin.totpEnabledAt) throw AppException.conflict('Two-factor sign-in is already on.');
    if (!admin.totpSecretEnc) throw AppException.conflict('Start the setup first.');
    if (!(await this.checkCode(admin, code))) {
      throw AppException.validation([{ field: 'code', messages: ["that code isn't right; check the app's time"] }]);
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const updated = await this.admins.update(admin.id, {
      totpEnabledAt: new Date(),
      totpRecoveryHashes: recoveryCodes.map((c) => this.recoveryHash(admin.id, c)),
    });
    securityLog('admin_two_factor_enabled', { adminId: admin.id });
    return { admin: this.toUser(updated), recoveryCodes };
  }

  /** New recovery codes (the old ones stop working); needs a current code from the app. */
  async regenerateRecoveryCodes(admin: AdminRow, code: string): Promise<{ admin: AdminUser; recoveryCodes: string[] }> {
    if (!admin.totpEnabledAt) throw AppException.conflict('Two-factor sign-in is not on.');
    if (!(await this.checkCode(admin, code))) {
      throw AppException.validation([{ field: 'code', messages: ["that code isn't right"] }]);
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const updated = await this.admins.update(admin.id, {
      totpRecoveryHashes: recoveryCodes.map((c) => this.recoveryHash(admin.id, c)),
    });
    securityLog('admin_recovery_codes_regenerated', { adminId: admin.id });
    return { admin: this.toUser(updated), recoveryCodes };
  }

  /** Turns two-factor sign-in off (password and a current code). Refused while the panel requires it. */
  async disableTwoFactor(admin: AdminRow, password: string, code: string): Promise<AdminUser> {
    if (!admin.totpEnabledAt) throw AppException.conflict('Two-factor sign-in is not on.');
    if (this.config.adminRequireTwoFactor) {
      throw AppException.conflict('Two-factor sign-in is required for every admin and cannot be turned off.');
    }
    if (!(await compare(password, admin.passwordHash))) {
      throw AppException.validation([{ field: 'password', messages: ['password is incorrect'] }]);
    }
    if (!(await this.checkCode(admin, code))) {
      throw AppException.validation([{ field: 'code', messages: ["that code isn't right"] }]);
    }
    const updated = await this.admins.update(admin.id, {
      totpEnabledAt: null,
      totpSecretEnc: null,
      totpRecoveryHashes: [],
    });
    securityLog('admin_two_factor_disabled', { adminId: admin.id });
    return this.toUser(updated);
  }

  /** Super admin reset (lost phone): two-factor off, every session signed out. */
  async resetTwoFactor(adminId: string): Promise<void> {
    await this.admins.update(adminId, { totpEnabledAt: null, totpSecretEnc: null, totpRecoveryHashes: [] });
    await this.revokeSessions(adminId, 'two_factor_reset');
  }

  /** Keyed hash, so a leaked database alone cannot be used to test recovery codes. */
  private recoveryHash(adminId: string, code: string): string {
    return sha256(`${adminId}:${normalizeRecoveryCode(code)}:${this.config.encryptionKey.toString('base64')}`);
  }

  /** An unused recovery code: removed as it is used (each one signs in once). */
  private async useRecoveryCode(admin: AdminRow, code: string): Promise<boolean> {
    const normalized = normalizeRecoveryCode(code);
    if (!RECOVERY_CODE_RE.test(normalized)) return false;
    const used = await this.admins.consumeRecoveryHash(admin.id, this.recoveryHash(admin.id, normalized));
    if (used) securityLog('admin_recovery_code_used', { adminId: admin.id, left: admin.totpRecoveryHashes.length - 1 });
    return used;
  }

  /** A current code for the admin's secret that was not used before (each code signs in once). */
  private async checkCode(admin: AdminRow, code: string): Promise<boolean> {
    if (!admin.totpSecretEnc) return false;
    let secret: string;
    try {
      secret = decryptString(admin.totpSecretEnc, this.config.encryptionKey);
    } catch {
      this.logger.warn({ adminId: admin.id }, 'two-factor secret could not be decrypted');
      return false;
    }
    const step = verifyTotp(secret, code);
    if (step === null) return false;
    const fresh = await this.redis.set(RedisKeys.adminTotpUsed(admin.id, step), '1', 'EX', TOTP_USED_TTL_SECONDS, 'NX');
    return fresh === 'OK';
  }

  async refresh(refreshToken: string | undefined, ctx: ClientContext): Promise<AuthTokens> {
    if (!refreshToken) throw AppException.unauthorized('Refresh token missing');
    const rotated = await this.sessions.rotate(refreshToken, 'admin', ctx);
    const admin = await this.admins.findById(rotated.subjectId);
    if (!admin || admin.status !== 'active') {
      await this.sessions.revokeAll('admin', rotated.subjectId);
      throw AppException.unauthorized('Admin account is not active');
    }
    return {
      accessToken: await this.tokens.signAdmin(admin.id, admin.role as AdminRole),
      refreshToken: rotated.token,
      expiresIn: this.tokens.accessTtlSeconds,
    };
  }

  logout(refreshToken: string | undefined): Promise<void> {
    return this.sessions.revoke(refreshToken, 'admin');
  }

  async updateMe(admin: AdminRow, dto: UpdateAdminMeDto): Promise<AdminUser> {
    const data: { name?: string; avatarUrl?: string | null; passwordHash?: string } = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.avatarUrl !== undefined) data.avatarUrl = dto.avatarUrl;
    if (dto.newPassword !== undefined) {
      if (!dto.currentPassword || !(await compare(dto.currentPassword, admin.passwordHash))) {
        throw AppException.validation([{ field: 'currentPassword', messages: ['current password is incorrect'] }]);
      }
      data.passwordHash = await hashPassword(dto.newPassword);
    }
    const updated = await this.admins.update(admin.id, data);
    if (data.passwordHash) await this.revokeSessions(admin.id, 'password_change');
    return this.toUser(updated);
  }

  async revokeSessions(adminId: string, reason: string): Promise<void> {
    await this.sessions.revokeAll('admin', adminId);
    securityLog('admin_sessions_revoked', { adminId, reason });
  }

  private async issue(admin: AdminRow, ctx: ClientContext): Promise<AuthTokens> {
    const [accessToken, refresh] = await Promise.all([
      this.tokens.signAdmin(admin.id, admin.role as AdminRole),
      this.sessions.issue('admin', admin.id, ctx),
    ]);
    return { accessToken, refreshToken: refresh.token, expiresIn: this.tokens.accessTtlSeconds };
  }
}
