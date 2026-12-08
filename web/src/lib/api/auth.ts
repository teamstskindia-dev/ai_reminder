import { api, request } from "./client";
import type { ExchangeResult, Session } from "./types";

export const authApi = {
  /** Trade the one-time OAuth code for a session (the API also sets the web cookies). */
  exchange: (code: string) =>
    request<ExchangeResult>("/auth/exchange", { method: "POST", body: { code }, skipAuthRefresh: true }).then(
      (r) => r.data,
    ),
  /** Email sign-in step 1: the API emails a 6-digit code (test accounts use their fixed code, no email). */
  emailStart: (email: string) =>
    request<void>("/auth/email/start", { method: "POST", body: { email }, skipAuthRefresh: true }).then(() => undefined),
  /** Email sign-in step 2: `platform: "web"` makes the API set the httpOnly auth cookies. */
  emailVerify: (email: string, code: string) =>
    request<ExchangeResult>("/auth/email/verify", {
      method: "POST",
      body: { email, code, platform: "web" },
      skipAuthRefresh: true,
    }).then((r) => r.data),
  me: (signal?: AbortSignal) => api.get<Session>("/auth/me", undefined, signal),
  logout: () => request<void>("/auth/logout", { method: "POST", body: {}, skipAuthRefresh: true }).then(() => undefined),
};
