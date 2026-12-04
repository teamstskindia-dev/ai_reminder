'use client';

import { Copy, Download, KeyRound, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { toast } from 'sonner';

import { FormSection } from '@/components/forms/form-section';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  useDisableTwoFactor,
  useEnableTwoFactor,
  useRegenerateRecoveryCodes,
  useSetupTwoFactor,
  type TwoFactorSetup,
} from '@/lib/api/auth';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminUser } from '@/lib/api/types';

const onlyDigits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

/** The secret in groups of four, easier to type into an app by hand. */
const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;

function CodeInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>Code from the app</FieldLabel>
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="123456"
        className="max-w-40"
        value={value}
        onChange={(e) => onChange(onlyDigits(e.target.value))}
      />
    </Field>
  );
}

/** Shown once after turning two-factor on (or getting new codes): only their hashes are kept. */
function RecoveryCodes({ email, codes, onDone }: { email: string; codes: string[]; onDone: () => void }) {
  const text = [`Remi Admin recovery codes for ${email}`, 'Each code works once.', '', ...codes].join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Recovery codes copied');
    } catch {
      toast.error('Could not copy. Select the codes and copy them by hand.');
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'remi-admin-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Alert>
      <KeyRound />
      <AlertTitle>Save your recovery codes now</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>
          If you lose your phone, sign in with one of these instead of the app code. Each works once. They will not be
          shown again.
        </p>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm select-all">
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
            <Copy /> Copy
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={download}>
            <Download /> Download
          </Button>
          <Button type="button" size="sm" onClick={onDone}>
            I saved them
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Two-factor sign-in (authenticator app): set up with a QR code or the secret, confirm with the first code, save
 * the recovery codes; get new recovery codes; turn off with password and a current code (not offered while the
 * panel requires it).
 */
export function TwoFactorSection({ admin }: { admin: AdminUser }) {
  const setup = useSetupTwoFactor();
  const enable = useEnableTwoFactor();
  const regenerate = useRegenerateRecoveryCodes();
  const disable = useDisableTwoFactor();
  const [pending, setPending] = useState<TwoFactorSetup | null>(null);
  const [shownCodes, setShownCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setCode('');
      setError(getErrorMessage(err));
    }
  };

  const start = () =>
    run(async () => {
      setCode('');
      setPending(await setup.mutateAsync());
    });

  const confirm = () =>
    run(async () => {
      if (code.length !== 6) throw new Error('Enter the 6-digit code from the app.');
      const result = await enable.mutateAsync(code);
      setPending(null);
      setCode('');
      setShownCodes(result.recoveryCodes);
    });

  const newCodes = () =>
    run(async () => {
      if (code.length !== 6) throw new Error('Enter a current 6-digit code from the app.');
      const result = await regenerate.mutateAsync(code);
      setCode('');
      setShownCodes(result.recoveryCodes);
    });

  const turnOff = () =>
    run(async () => {
      if (!password || code.length !== 6) throw new Error('Enter your password and a current 6-digit code.');
      await disable.mutateAsync({ password, code });
      setPassword('');
      setCode('');
    });

  return (
    <FormSection
      title="Two-factor sign-in"
      description="Ask for a code from an authenticator app (Google Authenticator, Authy, 1Password…) after your password, so a leaked password alone cannot open the admin panel."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Status</span>
          {admin.twoFactorEnabled ? (
            <Badge variant="secondary">
              <ShieldCheck /> On
            </Badge>
          ) : (
            <Badge variant="destructive">
              <ShieldOff /> Off
            </Badge>
          )}
          {admin.twoFactorEnabled ? (
            <span className="text-muted-foreground">· {admin.recoveryCodesLeft} recovery codes left</span>
          ) : null}
        </div>

        {admin.twoFactorRequired && !admin.twoFactorEnabled ? (
          <Alert variant="destructive">
            <ShieldOff />
            <AlertTitle>Required before you can use the admin panel</AlertTitle>
            <AlertDescription>Set it up below. Everything else stays locked until it is on.</AlertDescription>
          </Alert>
        ) : null}

        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {shownCodes ? (
          <RecoveryCodes email={admin.email} codes={shownCodes} onDone={() => setShownCodes(null)} />
        ) : null}

        {!admin.twoFactorEnabled && !pending ? (
          <Button type="button" onClick={() => void start()} disabled={setup.isPending}>
            {setup.isPending ? <Spinner /> : <Smartphone />} Set up two-factor sign-in
          </Button>
        ) : null}

        {!admin.twoFactorEnabled && pending ? (
          <div className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>Open your authenticator app and add an account.</li>
              <li>Scan this QR code, or type the setup key below.</li>
              <li>Enter the 6-digit code the app shows.</li>
            </ol>
            <div className="w-fit rounded-lg border bg-white p-3">
              <QRCodeSVG value={pending.otpauthUrl} size={176} marginSize={0} title="Two-factor setup QR code" />
            </div>
            <div className="text-sm">
              <p className="text-xs text-muted-foreground">Setup key</p>
              <code className="font-mono tracking-wider break-all select-all">{grouped(pending.secret)}</code>
            </div>
            <CodeInput id="two-factor-code" value={code} onChange={setCode} />
            <div className="flex gap-2">
              <Button type="button" onClick={() => void confirm()} disabled={enable.isPending}>
                {enable.isPending ? <Spinner /> : <ShieldCheck />} Turn on
              </Button>
              <Button type="button" variant="ghost" onClick={() => setPending(null)} disabled={enable.isPending}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {admin.twoFactorEnabled && !shownCodes ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {admin.twoFactorRequired
                ? 'Required for every admin. Need new recovery codes (the old ones stop working)? Enter a current code.'
                : 'Enter a current code to get new recovery codes, or with your password to turn two-factor off.'}
            </p>
            <CodeInput id="two-factor-manage-code" value={code} onChange={setCode} />
            <Button type="button" variant="outline" onClick={() => void newCodes()} disabled={regenerate.isPending}>
              {regenerate.isPending ? <Spinner /> : <KeyRound />} Get new recovery codes
            </Button>
            {!admin.twoFactorRequired ? (
              <>
                <Field>
                  <FieldLabel htmlFor="two-factor-password">Password (to turn off)</FieldLabel>
                  <Input
                    id="two-factor-password"
                    type="password"
                    autoComplete="current-password"
                    className="max-w-72"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </Field>
                <Button type="button" variant="destructive" onClick={() => void turnOff()} disabled={disable.isPending}>
                  {disable.isPending ? <Spinner /> : <ShieldOff />} Turn off
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                Lost your phone and your recovery codes? A super admin can reset it from Admins.
              </p>
            )}
          </div>
        ) : null}
      </div>
    </FormSection>
  );
}
