import { MB } from '../files/file-validation';
import {
  reserveUploadSlot,
  UPLOAD_MEMORY_BUDGET_BYTES,
  UPLOADS_PER_USER,
  uploadPoolUsage,
} from './upload-slots.interceptor';

describe('reserveUploadSlot', () => {
  it('limits the uploads one user runs at once and frees the slot on release', () => {
    const held: (() => void)[] = [];
    for (let i = 0; i < UPLOADS_PER_USER; i++) {
      const slot = reserveUploadSlot('user-a', 10 * MB);
      expect(typeof slot).toBe('function');
      held.push(slot as () => void);
    }
    expect(reserveUploadSlot('user-a', 10 * MB)).toBe('user_busy');
    // Someone else is not affected.
    const other = reserveUploadSlot('user-b', 10 * MB);
    expect(typeof other).toBe('function');

    held[0]();
    const again = reserveUploadSlot('user-a', 10 * MB);
    expect(typeof again).toBe('function');

    for (const release of [...held, other, again] as (() => void)[]) release();
    expect(uploadPoolUsage()).toEqual({ reservedBytes: 0, users: 0 });
  });

  it('refuses when the shared memory budget is full', () => {
    const big = reserveUploadSlot('user-c', UPLOAD_MEMORY_BUDGET_BYTES - 5 * MB);
    expect(typeof big).toBe('function');
    expect(reserveUploadSlot('user-d', 10 * MB)).toBe('server_busy');
    (big as () => void)();
    const fits = reserveUploadSlot('user-d', 10 * MB);
    expect(typeof fits).toBe('function');
    (fits as () => void)();
  });

  it('releasing twice gives back only one slot', () => {
    const slot = reserveUploadSlot('user-e', 10 * MB) as () => void;
    slot();
    slot();
    expect(uploadPoolUsage()).toEqual({ reservedBytes: 0, users: 0 });
  });
});
