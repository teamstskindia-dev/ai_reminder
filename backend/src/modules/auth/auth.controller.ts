import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiFoundResponse, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { MaintenanceExempt, ThrottleByUser } from '../../common/decorators/metadata.decorators';
import { clientContext } from '../../common/http/request.types';
import type { AppRequest } from '../../common/http/request.types';
import { isSessionRejected } from '../../common/errors/app.exception';
import { ApiDataResponse, ApiErrors } from '../../common/swagger/api-docs.decorators';
import { MeResult, SignInResult, TokensResult } from '../users/dto/users.responses.dto';
import { AuthCookiesService } from './auth-cookies.service';
import { CurrentUserId, UserAuth } from './auth.decorators';
import { AuthService } from './auth.service';
import {
  AppleSignInDto,
  EmailStartDto,
  EmailVerifyDto,
  ExchangeCodeDto,
  GoogleAuthQueryDto,
  RefreshTokenDto,
} from './dto/auth.dto';
import { EmailAuthService } from './email-auth.service';
import { GoogleAuthService } from './google-auth.service';

/**
 * Strict per-IP limit for the routes that sign someone in (codes and tokens can be guessed there).
 * Session routes (refresh, logout, me) keep the global limit: many users can share one IP (mobile carrier
 * NAT, office Wi-Fi), and a 429 on refresh must not end their sessions.
 */
const SIGN_IN_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@MaintenanceExempt()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly googleAuth: GoogleAuthService,
    private readonly emailAuth: EmailAuthService,
    private readonly cookies: AuthCookiesService,
  ) {}

  @Get('google')
  @Throttle(SIGN_IN_THROTTLE)
  @ApiOperation({
    summary: 'Start Google sign-in',
    description:
      'Redirects to the Google consent screen. Mobile must pass `platform=mobile`, an allow-listed ' +
      '`redirectUri` and a PKCE `codeChallenge` (S256). Open this URL in a browser; it is not a JSON endpoint.',
  })
  @ApiFoundResponse({ description: 'Redirect to Google.' })
  @ApiErrors('BAD_REQUEST')
  async google(@Query() query: GoogleAuthQueryDto, @Res() res: Response): Promise<void> {
    const url = await this.googleAuth.consentUrl(query.platform, query.redirectUri, query.codeChallenge);
    res.redirect(302, url);
  }

  @Get('google/callback')
  @Throttle(SIGN_IN_THROTTLE)
  @ApiOperation({
    summary: 'Google OAuth callback',
    description:
      'Called by Google with `code` and `state` (or `error`). Redirects to the website `/auth/callback` or the ' +
      'mobile `redirectUri` with a one-time `?code=` to pass to `POST /auth/exchange`, or with ' +
      '`?error=access_denied|oauth_failed|signups_disabled|account_suspended`. Failures are always redirects.',
  })
  @ApiFoundResponse({ description: 'Redirect to the website or the app with `?code=` or `?error=`.' })
  async googleCallback(@Query() query: Record<string, string | undefined>, @Res() res: Response): Promise<void> {
    res.redirect(302, await this.googleAuth.handleCallback(query));
  }

  @Post('exchange')
  @HttpCode(200)
  @Throttle(SIGN_IN_THROTTLE)
  @ApiOperation({
    summary: 'Exchange the one-time sign-in code for tokens',
    description:
      'The code is single use and short-lived. Mobile must send the PKCE `codeVerifier`. Web sign-ins also get ' +
      'the httpOnly auth cookies.',
  })
  @ApiDataResponse(SignInResult)
  @ApiErrors('UNAUTHORIZED', 'FORBIDDEN')
  async exchange(@Body() dto: ExchangeCodeDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { platform, ...result } = await this.auth.exchange(dto.code, dto.codeVerifier, clientContext(req));
    if (platform === 'web') this.cookies.set(res, 'user', result.tokens);
    return result;
  }

  @Post('email/start')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Email sign-in, step 1: send a 6-digit code',
    description:
      'Emails a code valid for 10 minutes (at most 5 codes per address per hour from one client, 15 from all ' +
      'clients). Works for new and existing ' +
      'accounts. In development without SMTP the code is printed in the API log.',
  })
  @ApiNoContentResponse({ description: 'Code sent.' })
  @ApiErrors('RATE_LIMITED', 'UPSTREAM_ERROR')
  async emailStart(@Body() dto: EmailStartDto, @Req() req: AppRequest): Promise<void> {
    await this.emailAuth.start(dto.email, clientContext(req).ip);
  }

  @Post('email/verify')
  @HttpCode(200)
  @Throttle(SIGN_IN_THROTTLE)
  @ApiOperation({
    summary: 'Email sign-in, step 2: verify the code',
    description:
      'Returns tokens like `POST /auth/exchange`. Creates the account on first sign-in (unless sign-ups are ' +
      'paused). A code is single use. A client gets 5 guesses per code (more are refused for that client only); ' +
      '15 wrong guesses for an address within an hour, from all clients, invalidate the code. ' +
      'With `platform: "web"` the website also gets the httpOnly auth cookies.',
  })
  @ApiDataResponse(SignInResult)
  @ApiErrors('UNAUTHORIZED', 'FORBIDDEN')
  async emailVerify(@Body() dto: EmailVerifyDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.emailSignIn(dto.email, dto.code, clientContext(req));
    // Mobile must never receive auth cookies (its HTTP stack may keep them); only the website asks for them.
    if (dto.platform === 'web') this.cookies.set(res, 'user', result.tokens);
    return result;
  }

  @Post('apple')
  @HttpCode(200)
  @Throttle(SIGN_IN_THROTTLE)
  @ApiOperation({
    summary: 'Sign in with Apple (iOS)',
    description:
      'Send the `identityToken` from Sign in with Apple (and the name, which Apple shares only the first time). ' +
      'The token is verified against the Apple signing keys; its audience must be in APPLE_CLIENT_IDS. Returns tokens like ' +
      '`POST /auth/exchange` and creates the account on first sign-in (unless sign-ups are paused).',
  })
  @ApiDataResponse(SignInResult)
  @ApiErrors('BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'UPSTREAM_ERROR')
  async apple(@Body() dto: AppleSignInDto, @Req() req: AppRequest) {
    return this.auth.appleSignIn(
      dto.identityToken,
      { givenName: dto.givenName, familyName: dto.familyName },
      clientContext(req),
      dto.nonce,
    );
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Rotate the refresh token',
    description:
      'Mobile sends `refreshToken` in the body; the website relies on the `remi_rt` cookie. The old refresh token ' +
      'stops working; reusing it revokes the whole session. Cookies are rotated only for cookie sessions, and ' +
      'cleared only when the session is rejected (401), never on a temporary failure.',
  })
  @ApiDataResponse(TokensResult)
  @ApiErrors('UNAUTHORIZED')
  async refresh(@Body() dto: RefreshTokenDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    // Mobile sends the token in the body and must never receive auth cookies (its HTTP stack may keep them).
    const cookieSession = !dto.refreshToken;
    const token = dto.refreshToken ?? this.cookies.readRefresh(req, 'user');
    try {
      const tokens = await this.auth.refresh(token, clientContext(req));
      if (cookieSession) this.cookies.set(res, 'user', tokens);
      return { tokens };
    } catch (err) {
      // A database or Redis hiccup must not sign the website out; only a rejected session does.
      if (cookieSession && isSessionRejected(err)) this.cookies.clear(res, 'user');
      throw err;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out (revokes the refresh token and clears the auth cookies)' })
  @ApiNoContentResponse({ description: 'Signed out.' })
  async logout(@Body() dto: RefreshTokenDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(dto.refreshToken ?? this.cookies.readRefresh(req, 'user'));
    this.cookies.clear(res, 'user');
  }

  @Get('me')
  @UserAuth()
  @ThrottleByUser()
  @ApiOperation({ summary: 'Get the signed-in user and their settings' })
  @ApiDataResponse(MeResult)
  me(@CurrentUserId() userId: string) {
    return this.auth.me(userId);
  }
}
