'use client';

import { FlaskConical, Plus, TriangleAlert, X } from 'lucide-react';
import { useFieldArray } from 'react-hook-form';

import { PageHeader } from '@/components/common/page-header';
import { SaveBar } from '@/components/forms/save-bar';
import { SettingLoader, SettingMeta, useSettingForm } from '@/components/forms/settings-form';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { AppSettingRecord } from '@/lib/api/types';
import { testAccountsSettingsSchema } from '@/lib/schemas/settings';

const MAX_ACCOUNTS = 20;

function TestAccountsForm({ record }: { record: AppSettingRecord<'testAccounts'> }) {
  const { form, onSubmit, canEdit, isSaving, readOnlyMessage } = useSettingForm(
    'testAccounts',
    testAccountsSettingsSchema,
    record,
  );
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'accounts' });
  const errors = form.formState.errors.accounts;

  return (
    <form onSubmit={onSubmit} noValidate>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Accounts</CardTitle>
          <CardDescription>
            Each email signs in with its fixed 6-digit code instead of an emailed one, on the app and the website
            (Sign in with email). A new address gets an account on its first sign-in.
          </CardDescription>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <SettingMeta record={record} />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert className="border-amber-500/40 text-amber-900 dark:text-amber-200">
            <TriangleAlert />
            <AlertTitle>Anyone with the email and code can sign in</AlertTitle>
            <AlertDescription>
              Use addresses only your team controls, and keep no real or private data in these accounts. Remove an
              entry to switch it back to normal emailed codes.
            </AlertDescription>
          </Alert>

          <fieldset disabled={!canEdit} className="space-y-3">
            <div className="hidden grid-cols-[minmax(0,1fr)_10rem_2rem] gap-2 px-1 text-xs font-medium text-muted-foreground md:grid">
              <span>Email</span>
              <span>Code (6 digits)</span>
              <span className="sr-only">Remove</span>
            </div>
            <ul className="space-y-3">
              {fields.map((field, index) => {
                const rowErrors = errors?.[index];
                return (
                  <li key={field.id} className="space-y-1.5 rounded-lg border p-2 md:border-0 md:p-0">
                    <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_10rem_2rem]">
                      <Input
                        {...form.register(`accounts.${index}.email`)}
                        type="email"
                        aria-label={`Test account ${index + 1} email`}
                        aria-invalid={Boolean(rowErrors?.email)}
                        placeholder="qa@yourcompany.com"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <Input
                        {...form.register(`accounts.${index}.code`)}
                        aria-label={`Test account ${index + 1} code`}
                        aria-invalid={Boolean(rowErrors?.code)}
                        placeholder="000000"
                        inputMode="numeric"
                        maxLength={6}
                        autoComplete="off"
                        className="font-mono tracking-widest"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove test account ${index + 1}`}
                        onClick={() => remove(index)}
                      >
                        <X />
                      </Button>
                    </div>
                    {rowErrors?.email || rowErrors?.code ? (
                      <FieldError className="text-xs md:pl-1" errors={[rowErrors.email, rowErrors.code]} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {fields.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <FlaskConical className="size-4" aria-hidden="true" /> No test accounts. Every address gets an emailed
                code.
              </p>
            ) : null}
            {errors?.root?.message || errors?.message ? (
              <FieldError className="text-xs" errors={[errors.root ?? { message: errors.message }]} />
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={fields.length >= MAX_ACCOUNTS}
              onClick={() => append({ email: '', code: '' })}
            >
              <Plus /> Add test account
            </Button>
          </fieldset>
        </CardContent>
      </Card>
      <SaveBar
        isDirty={form.formState.isDirty}
        isSaving={isSaving}
        canSave={canEdit}
        readOnlyMessage={readOnlyMessage}
        onReset={() => form.reset()}
      />
    </form>
  );
}

export function TestAccountsView() {
  return (
    <>
      <PageHeader
        title="Test accounts"
        description="Email sign-in accounts with a fixed code, for testing the app and the website without Google sign-in. Private: only admins can see or change them."
      />
      <SettingLoader settingKey="testAccounts">{(record) => <TestAccountsForm record={record} />}</SettingLoader>
    </>
  );
}
