import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UseInterceptors } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { MaintenanceExempt } from '../../common/decorators/metadata.decorators';
import { isSessionRejected } from '../../common/errors/app.exception';
import { clientContext } from '../../common/http/request.types';
import type { AppRequest } from '../../common/http/request.types';
import { ApiDataResponse, ApiErrors } from '../../common/swagger/api-docs.decorators';
import type { AdminRow } from '../../infra/prisma/models';
import { AuthCookiesService } from '../auth/auth-cookies.service';
import { AdminAuth, AllowWithoutTwoFactor, CurrentAdmin } from '../auth/auth.decorators';
import { AdminAuthService } from './admin-auth.service';
import { Audited, AuditInterceptor } from './audit';
import {
  AdminDisableTwoFactorDto,
  AdminEnableTwoFactorDto,
  AdminLoginDto,
  AdminRefreshDto,
  UpdateAdminMeDto,
} from './dto/admin.dto';
import {
  AdminRecoveryCodes,
  AdminSignInResult,
  AdminTokensResult,
  AdminTwoFactorSetup,
  AdminUser,
} from './dto/admin.responses.dto';

@ApiTags('admin: auth')
@MaintenanceExempt()
@UseInterceptors(AuditInterceptor)
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly auth: AdminAuthService,
    private readonly cookies: AuthCookiesService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Sign in with email and password',
    description:
      'Sets the httpOnly admin cookies and also returns the tokens. For an admin with two-factor sign-in, a ' +
      'request without `code` returns only `{ twoFactorRequired: true }`: send it again with the 6-digit code ' +
      '(each code works once). Repeated failures, wrong codes included, lock the email/IP briefly ' +
      '(`RATE_LIMITED` with `Retry-After`).',
  })
  @ApiDataResponse(AdminSignInResult)
  @ApiErrors('UNAUTHORIZED')
  async login(@Body() dto: AdminLoginDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto.email, dto.password, clientContext(req), dto.code);
    if ('tokens' in result) this.cookies.set(res, 'admin', result.tokens);
    return result;
  }

  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Rotate the admin refresh token',
    description: 'Uses `refreshToken` from the body, or the admin refresh cookie when omitted.',
  })
  @ApiDataResponse(AdminTokensResult)
  @ApiErrors('UNAUTHORIZED')
  async refresh(@Body() dto: AdminRefreshDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const cookieSession = !dto.refreshToken;
    try {
      const tokens = await this.auth.refresh(
        dto.refreshToken ?? this.cookies.readRefresh(req, 'admin'),
        clientContext(req),
      );
      if (cookieSession) this.cookies.set(res, 'admin', tokens);
      return { tokens };
    } catch (err) {
      // Only a rejected session clears the cookies; a temporary failure must not sign the admin out.
      if (cookieSession && isSessionRejected(err)) this.cookies.clear(res, 'admin');
      throw err;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @AdminAuth()
  @AllowWithoutTwoFactor()
  @ApiOperation({ summary: 'Sign out (revokes the refresh token and clears the admin cookies)' })
  @ApiNoContentResponse({ description: 'Signed out.' })
  async logout(@Body() dto: AdminRefreshDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(dto.refreshToken ?? this.cookies.readRefresh(req, 'admin'));
    this.cookies.clear(res, 'admin');
  }

  @Get('me')
  @AdminAuth()
  @AllowWithoutTwoFactor()
  @ApiOperation({ summary: 'Get the signed-in admin' })
  @ApiDataResponse(AdminUser)
  me(@CurrentAdmin() admin: AdminRow) {
    return this.auth.toUser(admin);
  }

  @Post('two-factor/setup')
  @HttpCode(200)
  @AdminAuth()
  @AllowWithoutTwoFactor()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Start setting up two-factor sign-in',
    description:
      'Returns a new authenticator secret (and its `otpauth://` link). It is not active until ' +
      '`POST /admin/auth/two-factor/enable` confirms a code from the app. Starting again replaces it.',
  })
  @ApiDataResponse(AdminTwoFactorSetup)
  @ApiErrors('CONFLICT')
  setupTwoFactor(@CurrentAdmin() admin: AdminRow) {
    return this.auth.setupTwoFactor(admin);
  }

  @Post('two-factor/enable')
  @HttpCode(200)
  @AdminAuth()
  @AllowWithoutTwoFactor()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audited('admin.two_factor_enable', 'admins')
  @ApiOperation({
    summary: 'Turn on two-factor sign-in with the first code from the authenticator app',
    description: 'Returns 10 one-time recovery codes. They are shown only here; only their hashes are stored.',
  })
  @ApiDataResponse(AdminRecoveryCodes)
  @ApiErrors('CONFLICT', 'VALIDATION_ERROR')
  enableTwoFactor(@CurrentAdmin() admin: AdminRow, @Body() dto: AdminEnableTwoFactorDto) {
    return this.auth.enableTwoFactor(admin, dto.code);
  }

  @Post('two-factor/recovery-codes')
  @HttpCode(200)
  @AdminAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audited('admin.recovery_codes_regenerate', 'admins')
  @ApiOperation({
    summary: 'Get new recovery codes (the old ones stop working)',
    description: 'Needs a current code from the authenticator app. The new codes are shown only in this response.',
  })
  @ApiDataResponse(AdminRecoveryCodes)
  @ApiErrors('CONFLICT', 'VALIDATION_ERROR')
  regenerateRecoveryCodes(@CurrentAdmin() admin: AdminRow, @Body() dto: AdminEnableTwoFactorDto) {
    return this.auth.regenerateRecoveryCodes(admin, dto.code);
  }

  @Post('two-factor/disable')
  @HttpCode(200)
  @AdminAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audited('admin.two_factor_disable', 'admins')
  @ApiOperation({
    summary: 'Turn off two-factor sign-in (password and a current code)',
    description: 'Refused (`CONFLICT`) while the panel requires two-factor sign-in for every admin.',
  })
  @ApiDataResponse(AdminUser)
  @ApiErrors('CONFLICT', 'VALIDATION_ERROR')
  disableTwoFactor(@CurrentAdmin() admin: AdminRow, @Body() dto: AdminDisableTwoFactorDto) {
    return this.auth.disableTwoFactor(admin, dto.password, dto.code);
  }

  @Patch('me')
  @AdminAuth()
  @AllowWithoutTwoFactor()
  @Audited('admin.update_self', 'admins')
  @ApiOperation({
    summary: 'Update own name, avatar or password',
    description:
      'Changing the password requires `currentPassword` and revokes every refresh session, so all devices ' +
      'must sign in again.',
  })
  @ApiDataResponse(AdminUser)
  updateMe(@CurrentAdmin() admin: AdminRow, @Body() dto: UpdateAdminMeDto) {
    return this.auth.updateMe(admin, dto);
  }
}
