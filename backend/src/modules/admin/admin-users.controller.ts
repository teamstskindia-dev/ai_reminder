import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDataResponse, ApiErrors, ApiPaginatedResponse } from '../../common/swagger/api-docs.decorators';
import { QueuedResult } from '../../common/swagger/common-results.dto';
import type { AppRequest } from '../../common/http/request.types';
import { clientContext } from '../../common/http/request.types';
import type { AdminRole } from '../../common/types/api.types';
import type { AdminRow } from '../../infra/prisma/models';
import { AdminAuth, CurrentAdmin } from '../auth/auth.decorators';
import { TranscriptSegment } from '../meetings/dto/meetings.responses.dto';
import { AdminUsersService } from './admin-users.service';
import { Audited, AuditInterceptor } from './audit';
import {
  AdminMeetingsQueryDto,
  AdminTranscriptAccessDto,
  AdminUpdateUserDto,
  AdminUsersQueryDto,
} from './dto/admin.dto';
import {
  AdminDashboardStats,
  AdminMeetingDetail,
  AdminMeetingListItem,
  AdminUserDetail,
  AdminUserListItem,
} from './dto/admin.responses.dto';

@ApiTags('admin: users & meetings')
@AdminAuth('viewer')
@UseInterceptors(AuditInterceptor)
@Controller('admin')
export class AdminUsersController {
  constructor(private readonly service: AdminUsersService) {}

  @Get('dashboard/stats')
  @ApiOperation({ summary: 'Get admin dashboard stats, queue health and 30-day charts' })
  @ApiDataResponse(AdminDashboardStats)
  stats() {
    return this.service.dashboardStats();
  }

  @Get('users')
  @ApiOperation({ summary: 'List users', description: 'Search by email or name; filter by status and plan.' })
  @ApiPaginatedResponse(AdminUserListItem)
  users(@Query() q: AdminUsersQueryDto) {
    return this.service.listUsers(q);
  }

  @Get('users/:id')
  @ApiOperation({ summary: 'Get a user with settings, integration, devices and usage stats' })
  @ApiDataResponse(AdminUserDetail)
  @ApiErrors('NOT_FOUND')
  user(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.userDetail(id);
  }

  @Patch('users/:id')
  @AdminAuth('admin')
  @Audited('user.update', 'users')
  @ApiOperation({
    summary: 'Rename, suspend or re-activate a user, or change their plan',
    description: 'Suspending signs the user out everywhere and cancels their scheduled bot joins.',
  })
  @ApiDataResponse(AdminUserDetail)
  @ApiErrors('NOT_FOUND')
  updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminUpdateUserDto) {
    return this.service.updateUser(id, dto);
  }

  @Delete('users/:id')
  @HttpCode(204)
  @AdminAuth('super_admin')
  @Audited('user.delete', 'users')
  @ApiOperation({ summary: 'Permanently delete a user and all their data' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiErrors('NOT_FOUND')
  async deleteUser(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.service.deleteUser(id);
  }

  @Get('meetings')
  @ApiOperation({ summary: 'List meetings across all users' })
  @ApiPaginatedResponse(AdminMeetingListItem)
  meetings(@Query() q: AdminMeetingsQueryDto) {
    return this.service.listMeetings(q);
  }

  @Get('meetings/:id')
  @ApiOperation({
    summary: 'Get any meeting with its owner (and, for admin and above, its report)',
    description:
      'The report, action items and description are what the user said: they are returned to admin and above ' +
      'only, and each such view is recorded in the audit log (`meeting.content_view`; no row, no content). ' +
      'A viewer gets the meeting without them and `contentHidden: true`.',
  })
  @ApiDataResponse(AdminMeetingDetail)
  @ApiErrors('NOT_FOUND')
  meeting(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminRow, @Req() req: AppRequest) {
    return this.service.meetingDetail(id, { adminId: admin.id, role: admin.role as AdminRole, ...clientContext(req) });
  }

  /**
   * A transcript is a user's private conversation: only admin and above may open one, they must say why,
   * and every view is written to the audit log before the transcript is returned (no row, no transcript).
   * POST so the reason travels in the body, not in URLs and access logs.
   */
  @Post('meetings/:id/transcript')
  @HttpCode(200)
  @AdminAuth('admin')
  @ApiOperation({
    summary: 'Read the full transcript of any meeting or recorded conversation',
    description:
      'Requires a reason. Every view is recorded in the audit log (`meeting.transcript_view`) with the ' +
      'reason; if the audit row cannot be written the transcript is not returned.',
  })
  @ApiDataResponse(TranscriptSegment, { isArray: true })
  @ApiErrors('NOT_FOUND', 'VALIDATION_ERROR')
  transcript(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminTranscriptAccessDto,
    @CurrentAdmin() admin: AdminRow,
    @Req() req: AppRequest,
  ) {
    return this.service.transcript(id, { adminId: admin.id, reason: dto.reason, ...clientContext(req) });
  }

  @Post('meetings/:id/reprocess')
  @HttpCode(200)
  @AdminAuth('admin')
  @Audited('meeting.reprocess', 'meetings')
  @ApiOperation({ summary: 'Re-run the AI pipeline for a meeting' })
  @ApiDataResponse(QueuedResult)
  @ApiErrors('NOT_FOUND')
  reprocess(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.reprocess(id);
  }

  @Delete('meetings/:id')
  @HttpCode(204)
  @AdminAuth('admin')
  @Audited('meeting.delete', 'meetings')
  @ApiOperation({ summary: 'Delete a meeting with its transcript, report and recording' })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiErrors('NOT_FOUND')
  async deleteMeeting(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.service.deleteMeeting(id);
  }
}
