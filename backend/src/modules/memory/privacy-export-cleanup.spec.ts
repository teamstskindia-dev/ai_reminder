import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StoredEntry, StorageService } from '../../infra/storage/storage.service';
import type { SettingsService } from '../content/settings.service';
import type { NotificationProducer } from '../notifications/notification-producer.service';
import { EXPORT_RETENTION_MS, PrivacyService } from './privacy.service';

const NOW = new Date('2026-11-30T03:45:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

function setup(tree: Record<string, StoredEntry[]>, configured = true) {
  const storage = {
    configured,
    list: jest.fn((folder: string) => Promise.resolve(tree[folder] ?? [])),
    remove: jest.fn(() => Promise.resolve()),
  };
  const service = new PrivacyService(
    {} as PrismaService,
    storage as unknown as StorageService,
    {} as AppConfig,
    {} as SettingsService,
    {} as NotificationProducer,
    {} as Redis,
    {} as Queue,
  );
  return { service, storage };
}

describe('PrivacyService.purgeExpiredExports', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterAll(() => jest.restoreAllMocks());

  it('deletes export files older than the link lifetime and keeps fresh ones', async () => {
    const { service, storage } = setup({
      exports: [
        { path: 'exports/u1', folder: true, createdAt: null },
        { path: 'exports/u2', folder: true, createdAt: null },
      ],
      'exports/u1': [
        { path: 'exports/u1/old.json', folder: false, createdAt: ago(EXPORT_RETENTION_MS + 60_000) },
        { path: 'exports/u1/fresh.json', folder: false, createdAt: ago(86_400_000) },
      ],
      'exports/u2': [
        { path: 'exports/u2/ancient.json', folder: false, createdAt: ago(90 * 86_400_000) },
        { path: 'exports/u2/unknown.json', folder: false, createdAt: null },
      ],
    });
    const res = await service.purgeExpiredExports(NOW);
    expect(storage.remove).toHaveBeenCalledWith(['exports/u1/old.json', 'exports/u2/ancient.json']);
    expect(res).toEqual({ scanned: 4, deleted: 2 });
  });

  it('keeps every file for at least the 3-day link lifetime', () => {
    expect(EXPORT_RETENTION_MS).toBeGreaterThanOrEqual(3 * 86_400_000);
  });

  it('does nothing when storage is not configured', async () => {
    const { service, storage } = setup({}, false);
    expect(await service.purgeExpiredExports(NOW)).toEqual({ scanned: 0, deleted: 0 });
    expect(storage.list).not.toHaveBeenCalled();
  });
});
