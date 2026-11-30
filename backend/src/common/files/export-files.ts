/** Storage folder holding one sub-folder per user: `exports/<userId>/<token>.json` (data exports, §10). */
export const EXPORTS_ROOT = 'exports';

/** Every export file of one user lives directly in this folder. */
export const exportFolder = (userId: string): string => `${EXPORTS_ROOT}/${userId}`;
