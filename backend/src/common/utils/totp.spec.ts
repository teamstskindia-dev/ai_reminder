import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUrl, totpCounter, verifyTotp } from './totp';

// RFC 6238 appendix B: SHA1 seed "12345678901234567890". The RFC lists 8-digit codes; 6 digits are the last six.
const RFC_SEED = Buffer.from('12345678901234567890', 'ascii');
const RFC_SECRET = base32Encode(RFC_SEED);

describe('base32', () => {
  it('round-trips and matches RFC 4648 vectors', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode('mzxw 6ytb-oi======').toString()).toBe('foobar');
    const random = Buffer.from(base32Decode(generateTotpSecret()));
    expect(random).toHaveLength(20);
  });

  it('rejects characters outside the alphabet', () => {
    expect(() => base32Decode('ABC1')).toThrow();
  });
});

describe('totp', () => {
  it('matches the RFC 6238 SHA1 test vectors', () => {
    const cases: [number, string][] = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
    ];
    for (const [seconds, code] of cases) {
      expect(hotp(RFC_SEED, totpCounter(seconds * 1000), 8)).toBe(code);
      expect(verifyTotp(RFC_SECRET, code.slice(-6), seconds * 1000)).toBe(totpCounter(seconds * 1000));
    }
  });

  it('accepts one step of clock drift either side, not more', () => {
    const t = 1_700_000_000_000;
    const code = hotp(RFC_SEED, totpCounter(t));
    expect(verifyTotp(RFC_SECRET, code, t + 30_000)).not.toBeNull();
    expect(verifyTotp(RFC_SECRET, code, t - 30_000)).not.toBeNull();
    expect(verifyTotp(RFC_SECRET, code, t + 90_000)).toBeNull();
  });

  it('rejects malformed and wrong codes', () => {
    const t = 1_700_000_000_000;
    expect(verifyTotp(RFC_SECRET, '12345', t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', t)).toBeNull();
    const code = hotp(RFC_SEED, totpCounter(t));
    const wrong = code === '000000' ? '111111' : '000000';
    expect(verifyTotp(RFC_SECRET, wrong, t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, t)).not.toBeNull();
  });

  it('builds an otpauth link authenticator apps read', () => {
    const url = otpauthUrl('Remi Admin', 'a@b.com', 'JBSWY3DPEHPK3PXP');
    expect(url).toBe(
      'otpauth://totp/Remi%20Admin%3Aa%40b.com?secret=JBSWY3DPEHPK3PXP&issuer=Remi+Admin&algorithm=SHA1&digits=6&period=30',
    );
  });
});
