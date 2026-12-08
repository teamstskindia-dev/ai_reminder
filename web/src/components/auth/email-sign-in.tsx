"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Mail } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authApi } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/query-keys";
import { safeNext } from "@/lib/safe-next";

type Step = "closed" | "email" | "code";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.message) return error.message;
  return "Something went wrong. Please try again.";
}

/**
 * Passwordless email sign-in: email → 6-digit code → session (the API sets the web cookies). Works for every
 * account, including the test accounts set up in the admin panel (they use their fixed code; no email is sent).
 */
export function EmailSignIn() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const next = useSearchParams().get("next");
  const [step, setStep] = useState<Step>("closed");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendCode(event?: FormEvent) {
    event?.preventDefault();
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalized)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.emailStart(normalized);
      setEmail(normalized);
      setCode("");
      setStep("code");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError("The code has 6 digits.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.emailVerify(email, code);
      queryClient.removeQueries({ queryKey: qk.session });
      router.replace(safeNext(next));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  if (step === "closed") {
    return (
      <Button type="button" variant="outline" size="lg" className="h-12 w-full gap-3" onClick={() => setStep("email")}>
        <Mail className="size-5" aria-hidden="true" />
        Continue with email
      </Button>
    );
  }

  if (step === "email") {
    return (
      <form onSubmit={sendCode} noValidate className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="sign-in-email">Email</Label>
          <Input
            id="sign-in-email"
            type="email"
            autoComplete="email"
            autoFocus
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "sign-in-error" : undefined}
          />
        </div>
        {error && (
          <p id="sign-in-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" className="h-12 w-full" disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Send code
        </Button>
      </form>
    );
  }

  return (
    <form onSubmit={verify} noValidate className="space-y-3">
      <p className="text-sm text-muted-foreground">
        We sent a 6-digit code to <span className="font-medium text-foreground">{email}</span>. It expires in 10
        minutes.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="sign-in-code">Code</Label>
        <Input
          id="sign-in-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          placeholder="000000"
          className="font-mono tracking-[0.4em]"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "sign-in-error" : undefined}
        />
      </div>
      {error && (
        <p id="sign-in-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" className="h-12 w-full" disabled={busy}>
        {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
        Sign in
      </Button>
      <div className="flex items-center justify-between text-sm">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setStep("email");
            setError(null);
          }}
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> Change email
        </button>
        <button
          type="button"
          className="text-primary hover:underline disabled:opacity-50"
          disabled={busy}
          onClick={() => void sendCode()}
        >
          Send a new code
        </button>
      </div>
    </form>
  );
}
