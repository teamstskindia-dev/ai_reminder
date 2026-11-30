import { httpJson } from '../connections/provider-http';
import { gmailFetchNew, MAX_PER_BATCH, outlookFetchNew } from './email-providers';

jest.mock('../connections/provider-http', () => {
  const actual = jest.requireActual<typeof import('../connections/provider-http')>('../connections/provider-http');
  return { ...actual, httpJson: jest.fn() };
});

const http = httpJson as jest.MockedFunction<typeof httpJson>;

/** A history record adding one inbox message. */
const rec = (n: number) => ({ id: `h${n}`, messagesAdded: [{ message: { id: `m${n}`, labelIds: ['INBOX'] } }] });
const msg = (id: string) => ({
  id,
  threadId: `t-${id}`,
  labelIds: ['INBOX'],
  internalDate: '1764460800000',
  payload: {
    headers: [
      { name: 'From', value: 'Asha <asha@example.com>' },
      { name: 'Subject', value: id },
    ],
  },
});

function gmailRoutes(historyPages: { history: unknown[]; historyId: string; nextPageToken?: string }[]) {
  const pages = [...historyPages];
  const historyCalls: string[] = [];
  http.mockImplementation((opts) => {
    const url = opts.url;
    if (url.includes('/history?')) {
      historyCalls.push(url);
      return Promise.resolve(pages.shift());
    }
    const id = decodeURIComponent(url.split('/messages/')[1].split('?')[0]);
    return Promise.resolve(msg(id));
  });
  return historyCalls;
}

describe('gmailFetchNew', () => {
  afterEach(() => http.mockReset());

  it('reads every history page when a few emails arrived across pages', async () => {
    const calls = gmailRoutes([
      { history: [rec(1), rec(2)], historyId: 'h2', nextPageToken: 'p2' },
      { history: [rec(3)], historyId: 'h9' },
    ]);
    const res = await gmailFetchNew('tok', 'h0');
    expect(res.emails.map((e) => e.id)).toEqual(['m1', 'm2', 'm3']);
    expect(res.cursor).toBe('h9');
    expect(res.more).toBe(false);
    expect(calls[1]).toContain('pageToken=p2');
  });

  it('with more than one batch waiting, keeps the oldest and resumes right after them (nothing skipped)', async () => {
    const total = MAX_PER_BATCH + 30;
    const records = Array.from({ length: total }, (_, i) => rec(i + 1));
    gmailRoutes([{ history: records, historyId: 'h-latest' }]);
    const res = await gmailFetchNew('tok', 'h0');
    expect(res.emails).toHaveLength(MAX_PER_BATCH);
    // The oldest ones, not the newest (the old code kept only the last 25 and jumped to the latest id).
    expect(res.emails[0].id).toBe('m1');
    expect(res.emails[MAX_PER_BATCH - 1].id).toBe(`m${MAX_PER_BATCH}`);
    expect(res.cursor).toBe(`h${MAX_PER_BATCH}`);
    expect(res.more).toBe(true);
  });

  it('skips messages that were deleted meanwhile', async () => {
    const { ProviderHttpError } =
      jest.requireActual<typeof import('../connections/provider-http')>('../connections/provider-http');
    http.mockImplementation((opts) => {
      if (opts.url.includes('/history?')) return Promise.resolve({ history: [rec(1), rec(2)], historyId: 'h5' });
      if (opts.url.includes('/messages/m1')) return Promise.reject(new ProviderHttpError('google', 404, null));
      return Promise.resolve(msg('m2'));
    });
    const res = await gmailFetchNew('tok', 'h0');
    expect(res.emails.map((e) => e.id)).toEqual(['m2']);
  });
});

describe('outlookFetchNew', () => {
  afterEach(() => http.mockReset());
  const graph = (id: string, at: string) => ({ id, receivedDateTime: at, subject: id, body: { content: 'hi' } });

  it('asks for emails at or after the cursor, so one from the same second is not skipped', async () => {
    http.mockResolvedValueOnce({ value: [graph('a', '2026-11-30T10:00:00Z'), graph('b', '2026-11-30T10:00:05Z')] });
    const res = await outlookFetchNew('tok', '2026-11-30T10:00:00Z');
    expect(decodeURIComponent(http.mock.calls[0][0].url)).toContain('receivedDateTime ge 2026-11-30T10:00:00Z');
    expect(res.emails.map((e) => e.id)).toEqual(['a', 'b']);
    expect(res.cursor).toBe('2026-11-30T10:00:05Z');
    expect(res.more).toBe(false);
  });

  it('says there is more when Graph has another page', async () => {
    http.mockResolvedValueOnce({
      value: [graph('a', '2026-11-30T10:00:01Z')],
      '@odata.nextLink': 'https://graph.microsoft.com/next',
    });
    const res = await outlookFetchNew('tok', '2026-11-30T10:00:00Z');
    expect(res.more).toBe(true);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('follows the next page when a whole page has the cursor’s own timestamp', async () => {
    const same = '2026-11-30T10:00:00Z';
    http
      .mockResolvedValueOnce({ value: [graph('a', same)], '@odata.nextLink': 'https://graph.microsoft.com/p2' })
      .mockResolvedValueOnce({ value: [graph('b', '2026-11-30T10:00:09Z')] });
    const res = await outlookFetchNew('tok', same);
    expect(http.mock.calls[1][0].url).toBe('https://graph.microsoft.com/p2');
    expect(res.emails.map((e) => e.id)).toEqual(['a', 'b']);
    expect(res.cursor).toBe('2026-11-30T10:00:09Z');
  });
});
