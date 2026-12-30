import { httpJson } from './provider-http';
import { buildAuthUrl, exchangeCode, TOOL_PROVIDERS } from './oauth-providers';

jest.mock('./provider-http', () => {
  const actual = jest.requireActual<typeof import('./provider-http')>('./provider-http');
  return { ...actual, httpJson: jest.fn() };
});

const http = httpJson as jest.MockedFunction<typeof httpJson>;

const client = { clientId: 'client-id', clientSecret: 'client-secret' };
const redirectUri = 'https://api.example.com/api/v1/integrations/oauth/callback';

describe('oauth-providers', () => {
  beforeEach(() => http.mockReset());

  // A provider with several registered redirect URLs (Todoist, Linear, Atlassian) refuses a consent
  // request that does not say which one to use.
  it.each(TOOL_PROVIDERS)('sends redirect_uri in the %s consent URL', (provider) => {
    const url = new URL(
      buildAuthUrl(provider, client, {
        redirectUri,
        state: 'state-1',
        codeChallenge: null,
        mode: 'send',
        tenant: 'common',
      }),
    );
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(url.searchParams.get('client_id')).toBe(client.clientId);
    expect(url.searchParams.get('state')).toBe('state-1');
  });

  it('sends the same redirect_uri when exchanging a Todoist code', async () => {
    http.mockResolvedValue({ access_token: 'token-1' });

    const tokens = await exchangeCode('todoist', client, {
      code: 'code-1',
      redirectUri,
      verifier: null,
      tenant: 'common',
      mode: 'send',
    });

    expect(tokens.accessToken).toBe('token-1');
    const body = http.mock.calls[0][0].body as URLSearchParams;
    expect(body.get('code')).toBe('code-1');
    expect(body.get('redirect_uri')).toBe(redirectUri);
  });
});
