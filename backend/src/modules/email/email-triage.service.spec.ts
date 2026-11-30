import { Logger } from '@nestjs/common';
import { GeminiBlockedError, type GeminiService } from '../../infra/gemini/gemini.service';
import type { PromptsRepository } from '../ai/prompts.repository';
import type { SettingsService } from '../content/settings.service';
import type { RawEmail } from './email-providers';
import { EmailTriageService, type TriageInput } from './email-triage.service';

const USER: TriageInput = { userName: 'Me', userEmail: 'me@x.com', profile: '', timezone: 'UTC', vip: [], muted: [] };
const email = (id: string, subject = 'Hello'): RawEmail => ({
  id,
  threadId: null,
  fromName: null,
  fromEmail: 'a@b.com',
  subject,
  text: 'Hi there',
  receivedAt: new Date('2026-11-30T09:00:00Z'),
  labels: [],
});

function setup(gemini: Partial<GeminiService>) {
  return new EmailTriageService(
    { isMock: false, ...gemini } as GeminiService,
    { get: jest.fn(() => Promise.resolve({ content: 'Sort these emails' })) } as unknown as PromptsRepository,
    { get: jest.fn(() => Promise.resolve({ model: 'm', appName: 'Remi' })) } as unknown as SettingsService,
  );
}

describe('EmailTriageService', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterAll(() => jest.restoreAllMocks());

  it('reports "not checked" (null) when the AI service fails, instead of filing the email as FYI', async () => {
    const service = setup({ generateJson: jest.fn(() => Promise.reject(new Error('503 unavailable'))) });
    expect(await service.triage(USER, [email('1'), email('2')])).toEqual([null, null]);
  });

  it('reports "not checked" for an email the AI left out of its answer', async () => {
    const answer = { items: [{ index: 0, category: 'urgent', summary: 'Pay now', why: 'Due today', detected: [] }] };
    const service = setup({ generateJson: jest.fn(() => Promise.resolve({ text: JSON.stringify(answer) })) } as never);
    const res = await service.triage(USER, [email('1'), email('2')]);
    expect(res[0]?.category).toBe('urgent');
    expect(res[1]).toBeNull();
  });

  it('uses the rules for good when the AI refuses the content (asking again would not help)', async () => {
    const service = setup({ generateJson: jest.fn(() => Promise.reject(new GeminiBlockedError('SAFETY'))) });
    const res = await service.triage(USER, [email('1', 'Urgent: sign today')]);
    expect(res[0]?.category).toBe('urgent');
  });

  it('uses the rules for good when no AI is configured (mock mode)', async () => {
    const service = setup({ isMock: true });
    const res = await service.triage(USER, [email('1')]);
    expect(res[0]).not.toBeNull();
  });
});
