import { z } from 'zod';

import { remoteDatabaseViolation } from './database-target';

/** Recall.ai regions (each has its own API host and API keys). */
export const RECALL_REGIONS = ['us-east-1', 'us-west-2', 'eu-central-1', 'ap-northeast-1'] as const;
export type RecallRegion = (typeof RECALL_REGIONS)[number];

const bool = (def: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return def;
      if (typeof v === 'boolean') return v;
      return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
    });

const int = (def: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === '') return def;
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: 'custom', message: `must be an integer between ${min} and ${max}` });
        return z.NEVER;
      }
      return n;
    });

const list = (def: string[]) =>
  z
    .string()
    .optional()
    .transform((v) =>
      v === undefined || v.trim() === ''
        ? def
        : v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
    );

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const secret = (name: string) =>
  z.string({ error: `${name} is required` }).min(32, `${name} must be at least 32 characters`);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: int(4000, 1, 65535),
    /**
     * Address the API listens on. Default: 127.0.0.1 in development (only this computer; the phone reaches it
     * through `adb reverse`), 0.0.0.0 otherwise. Containers set 0.0.0.0 (their port mapping decides exposure).
     */
    HOST: optionalString,
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    API_PUBLIC_URL: z.url().default('http://localhost:4000'),
    WEB_URL: z.url().default('http://localhost:3000'),
    ADMIN_URL: z.url().default('http://localhost:3001'),
    CORS_ORIGINS: list([]),
    COOKIE_DOMAIN: optionalString,
    COOKIE_SECURE: bool(false),
    /** Express `trust proxy`: false | true | hop count | comma list of subnets (e.g. "loopback, 10.0.0.0/8"). */
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((v): boolean | number | string => {
        const t = (v ?? '').trim();
        if (t === '' || t === 'false') return false;
        if (t === 'true') return true;
        if (/^\d+$/.test(t)) return Number(t);
        return t;
      }),
    SWAGGER_ENABLED: z
      .enum(['true', 'false', ''])
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    JSON_BODY_LIMIT: z.string().default('1mb'),

    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required (Supabase pooled connection, port 6543)' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgresql:// connection string'),
    DIRECT_URL: optionalString,
    DATABASE_POOL_MAX: int(10, 1, 100),
    /** Escape hatch for the "Supabase is production-only" rule (see database-target.ts). */
    ALLOW_REMOTE_DB_IN_DEV: bool(false),

    // Supabase is only used for Storage (recordings bucket); both are optional.
    SUPABASE_URL: optionalString.pipe(z.url().optional()),
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    SUPABASE_RECORDINGS_BUCKET: z.string().default('recordings'),

    REDIS_URL: z.string().default('redis://localhost:6379'),

    JWT_ACCESS_SECRET: secret('JWT_ACCESS_SECRET'),
    ADMIN_JWT_ACCESS_SECRET: secret('ADMIN_JWT_ACCESS_SECRET'),
    JWT_ACCESS_TTL_SECONDS: int(900, 60, 86400),
    REFRESH_TOKEN_TTL_DAYS: int(30, 1, 365),
    OAUTH_STATE_SECRET: secret('OAUTH_STATE_SECRET'),
    ENCRYPTION_KEY: z
      .string({ error: 'ENCRYPTION_KEY is required (base64 of 32 random bytes)' })
      .refine((v) => Buffer.from(v, 'base64').length === 32, {
        message: 'ENCRYPTION_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)',
      }),

    GOOGLE_CLIENT_ID: z.string({ error: 'GOOGLE_CLIENT_ID is required' }).min(1),
    GOOGLE_CLIENT_SECRET: z.string({ error: 'GOOGLE_CLIENT_SECRET is required' }).min(1),
    GOOGLE_REDIRECT_URI: z.url().default('http://localhost:4000/api/v1/auth/google/callback'),
    /** Default: remi:// + exp:// (Expo Go) in development, remi:// only in production. */
    MOBILE_REDIRECT_ALLOWLIST: list([]),
    /** Sign in with Apple audiences: the iOS bundle id (and a Services ID if the website adds Apple later). */
    APPLE_CLIENT_IDS: list(['com.remi.app']),

    GEMINI_API_KEY: optionalString,
    AI_MOCK: bool(false),

    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,

    SMTP_HOST: optionalString,
    SMTP_PORT: int(587, 1, 65535),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,

    /**
     * Test account for email sign-in: this address gets this fixed 6-digit code instead of an emailed one.
     * Set both or neither; empty = off. Anyone who knows the pair can sign in to that account.
     */
    DEMO_LOGIN_EMAIL: optionalString,
    DEMO_LOGIN_CODE: optionalString,

    EXPO_ACCESS_TOKEN: optionalString,

    ADMIN_SEED_EMAIL: optionalString,
    ADMIN_SEED_PASSWORD: optionalString,
    ADMIN_SEED_NAME: z.string().default('Super Admin'),
    /**
     * Admins must turn on two-factor sign-in before using the admin panel (they can still sign in and set it
     * up). Default: on in production, off otherwise.
     */
    ADMIN_REQUIRE_2FA: z
      .enum(['true', 'false', ''])
      .optional()
      .transform((v) => (v === '' ? undefined : v)),

    WEB_REVALIDATE_URL: optionalString,
    WEB_REVALIDATE_SECRET: optionalString,

    BOT_MODE: z.enum(['puppeteer', 'simulate']).default('simulate'),
    BOT_CONCURRENCY: int(1, 1, 10),
    /**
     * Persistent Chromium profile signed in to the bot's own Google account (see `bot-login` in the entrypoint).
     * Google Meet refuses signed-out automated guests, so production sets this. Unset = fresh temporary profile per job.
     */
    BOT_PROFILE_DIR: optionalString,
    CHROME_PATH: z.string().default('/usr/bin/chromium'),

    /**
     * Recall.ai managed meeting bots (admin → Meeting bot → Provider = Recall.ai). The key belongs to one region:
     * use the region your Recall.ai workspace was created in. Both secrets are optional until that provider is chosen.
     */
    RECALL_API_KEY: optionalString,
    RECALL_REGION: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.enum(RECALL_REGIONS).default('us-east-1'),
    ),
    /** Workspace verification secret (Recall.ai dashboard → Developers → API Keys & Secrets), `whsec_…`. */
    RECALL_WEBHOOK_SECRET: optionalString.pipe(
      z
        .string()
        .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/, 'RECALL_WEBHOOK_SECRET must be the whsec_… value from Recall.ai')
        .optional(),
    ),
    CALENDAR_SYNC_INTERVAL_MINUTES: int(10, 1, 1440),

    /**
     * Connected apps (user-flow §07 email, §08 tools). Each provider is offered in the app only when its OAuth
     * client is configured. Every provider redirects to INTEGRATIONS_REDIRECT_URI (default:
     * API_PUBLIC_URL + /api/v1/integrations/oauth/callback), which must be registered with that provider.
     * Gmail reuses GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.
     */
    INTEGRATIONS_REDIRECT_URI: optionalString.pipe(z.url().optional()),
    GMAIL_ENABLED: bool(true),
    MICROSOFT_CLIENT_ID: optionalString,
    MICROSOFT_CLIENT_SECRET: optionalString,
    MICROSOFT_TENANT: z.string().default('common'),
    NOTION_CLIENT_ID: optionalString,
    NOTION_CLIENT_SECRET: optionalString,
    ATLASSIAN_CLIENT_ID: optionalString,
    ATLASSIAN_CLIENT_SECRET: optionalString,
    LINEAR_CLIENT_ID: optionalString,
    LINEAR_CLIENT_SECRET: optionalString,
    TODOIST_CLIENT_ID: optionalString,
    TODOIST_CLIENT_SECRET: optionalString,
    EMAIL_POLL_INTERVAL_MINUTES: int(5, 1, 60),
  })
  .superRefine((env, ctx) => {
    if (!env.AI_MOCK && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY is required unless AI_MOCK=true',
      });
    }
    if (!env.DEMO_LOGIN_EMAIL !== !env.DEMO_LOGIN_CODE) {
      ctx.addIssue({
        code: 'custom',
        path: [env.DEMO_LOGIN_EMAIL ? 'DEMO_LOGIN_CODE' : 'DEMO_LOGIN_EMAIL'],
        message: 'Set both DEMO_LOGIN_EMAIL and DEMO_LOGIN_CODE, or neither',
      });
    }
    if (env.DEMO_LOGIN_CODE && !/^\d{6}$/.test(env.DEMO_LOGIN_CODE)) {
      ctx.addIssue({ code: 'custom', path: ['DEMO_LOGIN_CODE'], message: 'DEMO_LOGIN_CODE must be 6 digits' });
    }
    if (env.ADMIN_SEED_PASSWORD && env.ADMIN_SEED_PASSWORD.length < 12) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_SEED_PASSWORD'],
        message: 'ADMIN_SEED_PASSWORD must be at least 12 characters',
      });
    }
    const remoteDb = remoteDatabaseViolation(
      env.NODE_ENV,
      { DATABASE_URL: env.DATABASE_URL, DIRECT_URL: env.DIRECT_URL },
      env.ALLOW_REMOTE_DB_IN_DEV,
    );
    if (remoteDb) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: remoteDb });
    }
    if (env.BOT_PROFILE_DIR && env.BOT_CONCURRENCY > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['BOT_CONCURRENCY'],
        message: 'BOT_CONCURRENCY must be 1 with BOT_PROFILE_DIR (one signed-in profile cannot run two browsers)',
      });
    }
    if (env.CORS_ORIGINS.some((o) => o.includes('*'))) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must list exact origins (no "*")',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_ACCESS_SECRET', 'ADMIN_JWT_ACCESS_SECRET', 'OAUTH_STATE_SECRET'] as const) {
        if (isWeakSecret(env[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is an example/weak value; generate a random secret`,
          });
        }
      }
      if (new Set([env.JWT_ACCESS_SECRET, env.ADMIN_JWT_ACCESS_SECRET, env.OAUTH_STATE_SECRET]).size < 3) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'JWT, admin JWT and OAuth state secrets must differ',
        });
      }
      if (EXAMPLE_ENCRYPTION_KEYS.has(env.ENCRYPTION_KEY)) {
        ctx.addIssue({ code: 'custom', path: ['ENCRYPTION_KEY'], message: 'ENCRYPTION_KEY is the example value' });
      }
      if (!env.COOKIE_SECURE) {
        ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'COOKIE_SECURE must be true in production' });
      }
      if (env.MOBILE_REDIRECT_ALLOWLIST.some((e) => e.toLowerCase().startsWith('exp:'))) {
        ctx.addIssue({
          code: 'custom',
          path: ['MOBILE_REDIRECT_ALLOWLIST'],
          message:
            'exp:// (Expo Go) redirects must not be allowed in production: any Expo project could receive sign-in codes',
        });
      }
      if (env.AI_MOCK) {
        ctx.addIssue({ code: 'custom', path: ['AI_MOCK'], message: 'AI_MOCK must be false in production' });
      }
    }
  });

/** Values shipped in .env.example (and obvious placeholders) are rejected in production. */
export const EXAMPLE_SECRETS = new Set([
  'change-me-user-jwt-secret-at-least-32-characters-long',
  'change-me-admin-jwt-secret-at-least-32-characters-long',
  'change-me-oauth-state-secret-at-least-32-characters',
]);
export const EXAMPLE_ENCRYPTION_KEYS = new Set([
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
]);

export function isWeakSecret(value: string): boolean {
  const v = value.trim();
  return (
    v.length < 32 ||
    EXAMPLE_SECRETS.has(v) ||
    /^(change-?me|example|secret|password|test|dev)/i.test(v) ||
    new Set(v).size < 8
  );
}

export type Env = z.output<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}\nSee backend/.env.example.`);
  }
  return result.data;
}
