import { Logger } from '@nestjs/common';

const logger = new Logger('Security');

export type SecurityEvent =
  | 'refresh_token_reuse'
  | 'pkce_verification_failed'
  | 'oauth_state_invalid'
  | 'oauth_redirect_rejected'
  | 'admin_login_failed'
  | 'admin_login_locked'
  | 'admin_sessions_revoked'
  | 'user_sessions_revoked'
  | 'google_grant_revoked'
  | 'connected_app_access_lost'
  | 'email_code_failed'
  | 'email_code_locked'
  | 'admin_transcript_view'
  | 'admin_meeting_content_view'
  | 'admin_two_factor_failed'
  | 'admin_two_factor_enabled'
  | 'admin_two_factor_disabled'
  | 'admin_recovery_code_used'
  | 'admin_recovery_codes_regenerated';

/** Security events are logged at `warn` with a `security` tag so they can be alerted on. */
export function securityLog(event: SecurityEvent, fields: Record<string, unknown> = {}): void {
  logger.warn({ tag: 'security', event, ...fields }, `security: ${event}`);
}
