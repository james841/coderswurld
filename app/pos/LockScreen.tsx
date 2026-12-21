"use client";

import { useMemo, useState } from "react";
import { AlertCircle, Eye, EyeOff, Loader2, Lock, WifiOff } from "lucide-react";

import { checkOffline, getPerson, OFFLINE_REASON_TEXT, type StoredPerson } from "@/lib/offlineTill";

/**
 * The till's sign-in screen, shown after someone signs out of the till.
 *
 * The password is checked on this computer (see lib/offlineTill.ts), so it is
 * instant and works with no internet. Only people who signed in here with
 * internet recently (the shop picks how long: 7 to 90 days) can get in this way; anyone else is pointed to
 * the normal sign-in page.
 */
export default function LockScreen({
  orgId,
  orgName,
  branchId,
  branchName,
  people,
  note,
  onUnlock,
}: {
  orgId: string;
  orgName: string;
  branchId: string;
  branchName: string;
  /** People who can sign in here, most recent first, for quick picking. */
  people: { id: string; name: string; login: string }[];
  note?: string | null;
  onUnlock: (person: StoredPerson) => void;
}) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useMemo(() => (typeof navigator === "undefined" ? true : navigator.onLine), []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await checkOffline(orgId, login, password, branchId);
    if (result.ok) {
      const fresh = getPerson(result.person.id) ?? result.person;
      onUnlock(fresh);
      return;
    }
    setError(OFFLINE_REASON_TEXT[result.reason]);
    setBusy(false);
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-navy-950 p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-navy-900 text-white">
            <Lock className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate text-base font-extrabold text-ink-950">{orgName}</p>
            <p className="truncate text-sm text-ink-500">Till at {branchName}</p>
          </div>
        </div>

        <h1 className="text-xl font-extrabold text-ink-950">Who&rsquo;s selling?</h1>
        <p className="mt-1 text-sm text-ink-500">Sign in to open the till. This works without internet.</p>

        {note ? (
          <p className="mt-3 rounded-lg bg-warn-50 px-3 py-2 text-sm text-warn-700">{note}</p>
        ) : null}

        {people.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {people.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setLogin(p.login);
                  setError(null);
                  document.getElementById("lock-password")?.focus();
                }}
                className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
                  login === p.login
                    ? "border-navy-700 bg-navy-700 text-white"
                    : "border-hairline bg-white text-ink-800 hover:border-navy-300"
                }`}
              >
                {p.name}
              </button>
            ))}
          </div>
        ) : null}

        <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
          <label className="block">
            <span className="label">Email or your name</span>
            <input
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              className="input"
              autoComplete="username"
              autoFocus={people.length === 0}
              placeholder="you@yourshop.com or your name"
            />
          </label>
          <label className="block">
            <span className="flex items-center justify-between">
              <span className="label">Password</span>
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="flex items-center gap-1 text-xs font-semibold text-ink-500"
              >
                {show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                {show ? "Hide" : "Show"}
              </button>
            </span>
            <input
              id="lock-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type={show ? "text" : "password"}
              className="input"
              autoComplete="current-password"
            />
          </label>

          {error ? (
            <p className="flex items-start gap-2 rounded-lg bg-bad-50 px-3 py-2 text-sm text-bad-700" role="alert">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}

          <button type="submit" disabled={busy} className="btn btn-navy btn-lg h-12 w-full rounded-full text-base">
            {busy ? <Loader2 className="size-4 animate-spin" /> : "Open the till"}
          </button>
        </form>

        <div className="mt-4 border-t border-hairline pt-3 text-center text-sm">
          {online ? (
            <a href="/signin" className="font-semibold text-navy-700 hover:underline">
              First time on this computer? Sign in with internet
            </a>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-ink-500">
              <WifiOff className="size-4" aria-hidden />
              Offline. Sales are saved and sent when the internet is back.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
