import { Logger } from '@nestjs/common';
import { AdminUsersService } from './admin-users.service';
import type { AuditService } from './audit';

// The real MailService pulls in ESM-only `marked`; nothing here sends mail.
jest.mock('../../infra/mail/mail.service', () => ({ MailService: class {} }));

const ACCESS = {
  adminId: 'admin-1',
  reason: 'Support ticket #12: missing action items',
  ip: '10.0.0.1',
  userAgent: 'jest',
};
const SEGMENT = { seq: 0, speaker: 'Asha', text: 'private words', startMs: 0, endMs: 900, meetingId: 'm1' };

function setup(opts: { meeting?: boolean; auditFails?: boolean } = {}) {
  const order: string[] = [];
  const meetings = {
    findById: jest.fn(() =>
      Promise.resolve(opts.meeting === false ? null : { id: 'm1', userId: 'user-1', source: 'capture' }),
    ),
  };
  const transcripts = {
    listAll: jest.fn(() => {
      order.push('read');
      return Promise.resolve([SEGMENT]);
    }),
  };
  const audit = {
    recordOrThrow: jest.fn(() => {
      order.push('audit');
      return opts.auditFails ? Promise.reject(new Error('db down')) : Promise.resolve();
    }),
  };
  const none = {} as never;
  const service = new AdminUsersService(
    none,
    none,
    meetings as never,
    transcripts as never,
    none,
    none,
    none,
    none,
    none,
    audit as unknown as AuditService,
    none,
  );
  return { service, order, audit, transcripts };
}

describe('AdminUsersService.transcript', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterAll(() => jest.restoreAllMocks());

  it('records the view with the reason in the audit log before reading the transcript', async () => {
    const { service, order, audit } = setup();
    const segments = await service.transcript('m1', ACCESS);
    expect(order).toEqual(['audit', 'read']);
    expect(audit.recordOrThrow).toHaveBeenCalledWith({
      adminId: 'admin-1',
      action: 'meeting.transcript_view',
      entity: 'meetings',
      entityId: 'm1',
      changes: { reason: ACCESS.reason, userId: 'user-1', source: 'capture' },
      ip: '10.0.0.1',
      userAgent: 'jest',
    });
    expect(segments).toEqual([{ seq: 0, speaker: 'Asha', text: 'private words', startMs: 0, endMs: 900 }]);
  });

  it('returns nothing when the audit row cannot be written', async () => {
    const { service, transcripts } = setup({ auditFails: true });
    await expect(service.transcript('m1', ACCESS)).rejects.toThrow();
    expect(transcripts.listAll).not.toHaveBeenCalled();
  });

  it('404s an unknown meeting without writing an audit row', async () => {
    const { service, audit } = setup({ meeting: false });
    await expect(service.transcript('m1', ACCESS)).rejects.toThrow();
    expect(audit.recordOrThrow).not.toHaveBeenCalled();
  });
});
