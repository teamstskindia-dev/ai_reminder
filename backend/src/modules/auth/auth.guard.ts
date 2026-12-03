import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import type { AppRequest } from '../../common/http/request.types';
import type { AdminRole } from '../../common/types/api.types';
import { AdminsRepository } from './admins.repository';
import { COOKIES, extractAccessToken } from './auth-cookies.service';
import { AppConfig } from '../../config/app-config';
import { ALLOW_WITHOUT_TWO_FACTOR_META, AUTH_META, AuthRequirement, hasRole } from './auth.decorators';
import { TokenService } from './token.service';
import { UserAccessBlocklist } from './user-access-blocklist';

/**
 * Global guard driven by @UserAuth() / @AdminAuth(role) metadata (handler overrides class).
 * Routes without metadata are public.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly admins: AdminsRepository,
    private readonly blocklist: UserAccessBlocklist,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const requirement = this.reflector.getAllAndOverride<AuthRequirement | undefined>(AUTH_META, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requirement) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const cookies = req.cookies as Record<string, string | undefined> | undefined;

    if (requirement.kind === 'user') {
      const token = extractAccessToken(req.headers, cookies, COOKIES.userAccess);
      if (!token) throw AppException.unauthorized();
      const payload = await this.tokens.verifyUser(token);
      // Suspended or deleted since this token was issued.
      if (await this.blocklist.isBlocked(payload.sub, payload.iat)) {
        throw AppException.unauthorized('Your session has ended. Please sign in again.');
      }
      req.user = { id: payload.sub };
      RequestContext.set({ userId: payload.sub });
      return true;
    }

    const token = extractAccessToken(req.headers, cookies, COOKIES.adminAccess);
    if (!token) throw AppException.unauthorized();
    const payload = await this.tokens.verifyAdmin(token);
    const admin = await this.admins.findById(payload.sub);
    if (!admin || admin.status !== 'active') throw AppException.unauthorized('Admin account is not active');
    if (!hasRole(admin.role as AdminRole, requirement.minRole)) {
      throw AppException.forbidden(`This action requires the ${requirement.minRole} role`);
    }
    if (this.config.adminRequireTwoFactor && !admin.totpEnabledAt) {
      const allowed = this.reflector.getAllAndOverride<boolean | undefined>(ALLOW_WITHOUT_TWO_FACTOR_META, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!allowed) {
        throw AppException.forbidden('Turn on two-factor sign-in in your profile to use the admin panel.');
      }
    }
    req.admin = admin;
    RequestContext.set({ adminId: admin.id });
    return true;
  }
}
