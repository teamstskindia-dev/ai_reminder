import { hash } from 'bcryptjs';
import type { Redis } from 'ioredis';
import { RateLimitedError, UnauthorizedError } from '../../common/errors/app.exception';
import { decryptString } from '../../common/utils/crypto.util';
import { base32Decode, hotp, totpCounter } from '../../common/utils/totp';
import type { AppConfig } from '../../config/app-config';
import type { AdminRow } from '../../infra/prisma/models';
import type { AdminsRepository } from '../auth/admins.repository';
import type { RefreshSessionService } from '../auth/refresh-session.service';
import type { TokenService } from '../auth/token.service';
import { AdminAuthService } from './admin-auth.service';

/** The Redis commands AdminAuthService and its login throttle use (TTLs are not modelled). */
class FakeRedis {
  readonly data = new Map<string, string>();
  get(key: string) {
    return Promise.resolve(this.data.get(key) ?? null);
  }
  set(key: string, value: string, ...args: unknown[]) {
    if (args.includes('NX') && this.data.has(key)) return Promise.resolve(null);
    this.data.set(key, value);
    return Promise.resolve('OK');
  }
  del(...keys: string[]) {
    let n = 0;
    for (const k of keys) if (this.data.delete(k)) n++;
    return Promise.resolve(n);
  }
  /** Like Redis: -2 for a missing key. */
  ttl(key: string) {
    return Promise.resolve(this.data.has(key) ? 60 : -2);
  }
  multi() {
    const ops: (() => unknown)[] = [];
    const chain = {
      set: (key: string, value: string, ...args: unknown[]) => {
        ops.push(() => (args.includes('NX') && this.data.has(key) ? null : (this.data.set(key, value), 'OK')));
        return chain;
      },
      incr: (key: string) => {
        ops.push(() => {
          const next = Number(this.data.get(key) ?? '0') + 1;
          this.data.set(key, String(next));
          return next;
        });
        return chain;
      },
      exec: () => Promise.resolve(ops.map((op) => [null, op()] as [null, unknown])),
    };
    return chain;
  }
}

const PASSWORD = 'correct horse battery';
const KEY = Buffer.alloc(32, 9);

async function setup(opts: { requireTwoFactor?: boolean } = {}) {
  const row: AdminRow = {
    id: 'admin-1',
    email: 'ops@example.com',
    name: 'Ops',
    passwordHash: await hash(PASSWORD, 4),
    role: 'super_admin',
    status: 'active',
    avatarUrl: null,
    lastLoginAt: null,
    totpSecretEnc: null,
    totpEnabledAt: null,
    totpRecoveryHashes: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const admins = {
    findByEmail: jest.fn((email: string) => Promise.resolve(email === row.email ? row : null)),
    findById: jest.fn(() => Promise.resolve(row)),
    update: jest.fn((_id: string, data: Partial<AdminRow>) => {
      Object.assign(row, data);
      return Promise.resolve(row);
    }),
    consumeRecoveryHash: jest.fn((_id: string, codeHash: string) => {
      if (!row.totpRecoveryHashes.includes(codeHash)) return Promise.resolve(false);
      row.totpRecoveryHashes = row.totpRecoveryHashes.filter((h) => h !== codeHash);
      return Promise.resolve(true);
    }),
  };
  const tokens = { signAdmin: jest.fn(() => Promise.resolve('access')), accessTtlSeconds: 900 };
  const sessions = {
    issue: jest.fn(() => Promise.resolve({ token: 'refresh' })),
    revokeAll: jest.fn(() => Promise.resolve()),
  };
  const config = {
    encryptionKey: KEY,
    adminRequireTwoFactor: opts.requireTwoFactor ?? false,
    adminSeed: {},
  };
  const service = new AdminAuthService(
    admins as unknown as AdminsRepository,
    tokens as unknown as TokenService,
    sessions as unknown as RefreshSessionService,
    config as unknown as AppConfig,
    new FakeRedis() as unknown as Redis,
  );
  /** The code the authenticator app would show now (or `stepsAgo` steps earlier). */
  const codeNow = (stepsAgo = 0) => {
    const secret = decryptString(row.totpSecretEnc as string, KEY);
    return hotp(base32Decode(secret), totpCounter(Date.now()) - stepsAgo);
  };
  const ctx = { ip: '10.0.0.1', userAgent: 'jest' };
  return { service, row, sessions, codeNow, ctx };
}

async function turnOn(s: Awaited<ReturnType<typeof setup>>): Promise<string[]> {
  await s.service.setupTwoFactor(s.row);
  return (await s.service.enableTwoFactor(s.row, s.codeNow(1))).recoveryCodes;
}

describe('AdminAuthService two-factor sign-in', () => {
  it('signs in with only a password while two-factor is off', async () => {
    const s = await setup();
    const result = await s.service.login(s.row.email, PASSWORD, s.ctx);
    expect(result).toMatchObject({ tokens: { accessToken: 'access' }, admin: { twoFactorEnabled: false } });
  });

  it('stores the secret encrypted and only turns on after a valid code', async () => {
    const s = await setup();
    const { secret, otpauthUrl } = await s.service.setupTwoFactor(s.row);
    expect(s.row.totpSecretEnc).not.toContain(secret);
    expect(otpauthUrl).toContain(`secret=${secret}`);
    expect(s.row.totpEnabledAt).toBeNull();
    await expect(s.service.enableTwoFactor(s.row, '000000')).rejects.toThrow();
    const { admin: user, recoveryCodes } = await s.service.enableTwoFactor(s.row, s.codeNow());
    expect(user.twoFactorEnabled).toBe(true);
    expect(user.recoveryCodesLeft).toBe(10);
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    // Only hashes are stored.
    for (const c of recoveryCodes) expect(s.row.totpRecoveryHashes.join()).not.toContain(c.replace('-', ''));
  });

  it('asks for the code after a correct password, then signs in with it', async () => {
    const s = await setup();
    await turnOn(s);
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx)).resolves.toEqual({ twoFactorRequired: true });
    const result = await s.service.login(s.row.email, PASSWORD, s.ctx, s.codeNow());
    expect(result).toMatchObject({ tokens: { accessToken: 'access' }, admin: { twoFactorEnabled: true } });
  });

  it('never reveals the two-factor step for a wrong password', async () => {
    const s = await setup();
    await turnOn(s);
    await expect(s.service.login(s.row.email, 'wrong', s.ctx)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('refuses a wrong code and a code that was already used', async () => {
    const s = await setup();
    await turnOn(s);
    const code = s.codeNow();
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, wrong)).rejects.toThrow(/isn't right/);
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, code)).resolves.toHaveProperty('tokens');
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, code)).rejects.toThrow(/isn't right/);
  });

  it('locks the sign-in after repeated wrong codes', async () => {
    const s = await setup();
    await turnOn(s);
    const wrong = s.codeNow() === '000000' ? '111111' : '000000';
    let locked = false;
    for (let i = 0; i < 20 && !locked; i++) {
      try {
        await s.service.login(s.row.email, PASSWORD, s.ctx, wrong);
      } catch (err) {
        locked = err instanceof RateLimitedError;
      }
    }
    expect(locked).toBe(true);
  });

  it('turns off with password and code, but not while the panel requires it', async () => {
    const required = await setup({ requireTwoFactor: true });
    await turnOn(required);
    await expect(required.service.disableTwoFactor(required.row, PASSWORD, required.codeNow())).rejects.toThrow(
      /required/,
    );

    const s = await setup();
    await turnOn(s);
    await expect(s.service.disableTwoFactor(s.row, 'wrong', s.codeNow())).rejects.toThrow();
    const user = await s.service.disableTwoFactor(s.row, PASSWORD, s.codeNow());
    expect(user.twoFactorEnabled).toBe(false);
    expect(s.row.totpSecretEnc).toBeNull();
  });

  it('signs in with a recovery code once, then refuses it', async () => {
    const s = await setup();
    const codes = await turnOn(s);
    const typed = codes[0].toUpperCase().replace('-', ' ');
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, typed)).resolves.toMatchObject({
      admin: { recoveryCodesLeft: 9 },
    });
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, codes[0])).rejects.toThrow(/isn't right/);
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, 'aaaaa-bbbbb')).rejects.toThrow(/isn't right/);
  });

  it('new recovery codes replace the old ones', async () => {
    const s = await setup();
    const old = await turnOn(s);
    await expect(s.service.regenerateRecoveryCodes(s.row, '000000')).rejects.toThrow();
    const { recoveryCodes } = await s.service.regenerateRecoveryCodes(s.row, s.codeNow());
    expect(recoveryCodes).toHaveLength(10);
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, old[1])).rejects.toThrow(/isn't right/);
    await expect(s.service.login(s.row.email, PASSWORD, s.ctx, recoveryCodes[1])).resolves.toHaveProperty('tokens');
  });

  it('a super admin reset turns it off and signs the admin out everywhere', async () => {
    const s = await setup();
    await turnOn(s);
    await s.service.resetTwoFactor(s.row.id);
    expect(s.row.totpEnabledAt).toBeNull();
    expect(s.sessions.revokeAll).toHaveBeenCalledWith('admin', s.row.id);
  });
});
