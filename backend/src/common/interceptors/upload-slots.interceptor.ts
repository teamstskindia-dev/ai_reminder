import { CallHandler, ExecutionContext, Injectable, NestInterceptor, Type, mixin } from '@nestjs/common';
import { Observable, defer, finalize } from 'rxjs';
import { AppException } from '../errors/app.exception';
import { MB } from '../files/file-validation';
import type { AppRequest } from '../http/request.types';

/** Memory this process may hold in buffered uploads at once, summed over every upload route. */
export const UPLOAD_MEMORY_BUDGET_BYTES = 512 * MB;
/** Uploads one user may have in flight at once, over every upload route. */
export const UPLOADS_PER_USER = 2;

/** Shared by every route that uses the interceptor (one pool per process). */
const pool = { reservedBytes: 0, perUser: new Map<string, number>() };

/** Takes a slot; returns the release function, or the reason it was refused. */
export function reserveUploadSlot(key: string, maxBytes: number): (() => void) | 'user_busy' | 'server_busy' {
  const mine = pool.perUser.get(key) ?? 0;
  if (mine >= UPLOADS_PER_USER) return 'user_busy';
  if (pool.reservedBytes + maxBytes > UPLOAD_MEMORY_BUDGET_BYTES) return 'server_busy';
  pool.reservedBytes += maxBytes;
  pool.perUser.set(key, mine + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pool.reservedBytes = Math.max(0, pool.reservedBytes - maxBytes);
    const left = (pool.perUser.get(key) ?? 1) - 1;
    if (left > 0) pool.perUser.set(key, left);
    else pool.perUser.delete(key);
  };
}

/** Current usage (for tests). */
export function uploadPoolUsage(): { reservedBytes: number; users: number } {
  return { reservedBytes: pool.reservedBytes, users: pool.perUser.size };
}

/**
 * Caps the uploads buffered in memory at once (multer's memoryStorage holds each file whole), so parallel
 * uploads cannot exhaust the API's memory: each request reserves its route's maximum file size from a shared
 * budget, and one user may run at most UPLOADS_PER_USER uploads at a time. List it BEFORE the FileInterceptor:
 * interceptors run in order, so a request without room is refused (429) before its body is read. The slot is
 * freed when the response closes, however the request ends (success, error, client abort).
 */
export function UploadSlotsInterceptor(maxBytes: number): Type<NestInterceptor> {
  @Injectable()
  class UploadSlots implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
      const http = context.switchToHttp();
      const req = http.getRequest<AppRequest>();
      const slot = reserveUploadSlot(req.user?.id ?? req.ip ?? 'unknown', maxBytes);
      if (slot === 'user_busy') {
        throw AppException.rateLimited('Another upload is still running. Try again in a moment.', 5);
      }
      if (slot === 'server_busy') {
        throw AppException.rateLimited('The server is busy with uploads. Try again in a moment.', 10);
      }
      // The response's `close` (sent, or connection gone) frees the slot even if the handler never runs. Not
      // the request's `close`, which fires as soon as the body has been read, while the file is still in memory.
      http.getResponse<{ once(event: 'close', cb: () => void): unknown }>().once('close', slot);
      return defer(() => next.handle()).pipe(finalize(slot));
    }
  }
  return mixin(UploadSlots);
}
