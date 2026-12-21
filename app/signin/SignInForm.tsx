"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout, netRecentlyFailed } from "@/lib/net";
import { checkOffline, rememberPerson, setActive, OFFLINE_REASON_TEXT, type OfflineProfile } from "@/lib/offlineTill";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";

/**
 * The sign-in form.
 *
 * Two details that matter more than they look:
 *
 *   • `router.replace`, not `push` — sign-in must not sit in the back stack.
 *     A cashier hitting Back after logging in should not land on a login screen
 *     with their credentials still in the form.
 *
 *   • The redirect target comes from the server, which knows the user's role.
 *     A cashier goes straight to the till.
 */

interface OrgChoice {
  id: string;
  name: string;
}

export function SignInForm({ next }: { next?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [organizations, setOrganizations] = useState<OrgChoice[] | null>(null);
  const [organizationId, setOrganizationId] = useState<string>("");
  /** No internet: offer the till saved on this computer instead of waiting. */
  const [offline, setOffline] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);

    // No internet: check the password on this computer instead. Anyone who
    // signed in here with internet recently (the shop picks: 7 to 90 days) can open the till.
    const tryOffline = async () => {
      setOffline(true);
      const result = await checkOffline("", String(form.get("login") ?? ""), String(form.get("password") ?? ""));
      if (result.ok) {
        setActive(result.person.orgId, result.person.id);
        // The till is saved on this computer and opens without internet.
        window.location.href = "/pos";
        return;
      }
      setError(
        result.reason === "unknown"
          ? "You're offline. This name or email hasn't signed in on this computer before, so it needs the internet the first time."
          : OFFLINE_REASON_TEXT[result.reason],
      );
      setBusy(false);
    };

    if ((typeof navigator !== "undefined" && !navigator.onLine) || netRecentlyFailed()) {
      await tryOffline();
      return;
    }

    try {
      const response = await fetchWithTimeout("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          login: form.get("login"),
          password: form.get("password"),
          ...(organizationId ? { organizationId } : {}),
        }),
      }, 10000);
      const body = await response.json();

      if (response.status === 409 && Array.isArray(body.organizations)) {
        setOrganizations(body.organizations);
        setOrganizationId(body.organizations[0]?.id ?? "");
        setError(body.error ?? null);
        setBusy(false);
        return;
      }

      if (!response.ok) {
        setError(body.error ?? "We couldn't sign you in. Please try again.");
        setBusy(false);
        return;
      }

      // Remember this person so they can sign in to the till here offline.
      const profile = body.offline as OfflineProfile | null | undefined;
      if (profile) {
        await rememberPerson(profile, String(form.get("password") ?? "")).catch(() => undefined);
        setActive(profile.orgId, profile.id);
      }

      // Keep `busy` true through the navigation — the button stays disabled so a
      // second click can't fire a second sign-in mid-redirect.
      const destination = next || body.redirectTo || "/dashboard";
      router.replace(destination);
      router.refresh();
    } catch {
      // The server couldn't be reached: try this computer's offline sign-in.
      await tryOffline();
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {organizations ? (
        <div>
          <label className="label" htmlFor="organizationId">
            Which business?
          </label>
          <select
            id="organizationId"
            className="select h-12 rounded-xl"
            value={organizationId}
            onChange={(event) => setOrganizationId(event.target.value)}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div>
        <label className="label" htmlFor="login">
          Email or your name
        </label>
        <input
          id="login"
          name="login"
          type="text"
          required
          autoComplete="username"
          autoCapitalize="words"
          autoFocus
          spellCheck={false}
          placeholder="you@yourshop.com or Blessing Adeyemi"
          className="input h-12 rounded-xl"
        />
        <p className="mt-1.5 text-xs text-ink-500">
          No email? Type your name exactly as your manager added it.
        </p>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label className="label" htmlFor="password">
            Password
          </label>
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            className="mb-1.5 inline-flex items-center gap-1 text-xs font-semibold text-ink-500 hover:text-ink-800"
          >
            {showPassword ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
        <input
          id="password"
          name="password"
          type={showPassword ? "text" : "password"}
          required
          autoComplete="current-password"
          placeholder="••••••••"
          className="input h-12 rounded-xl"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-bad-100 bg-bad-50 p-3 text-sm text-bad-700"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}

      {offline ? (
        <a href="/pos" className="btn btn-outline h-11 w-full rounded-full">
          Open the till on this computer (works offline)
        </a>
      ) : null}

      <button type="submit" disabled={busy} className="btn btn-navy btn-lg h-12 w-full rounded-full text-base shadow-[0_10px_24px_-10px_rgb(29_78_216/0.7)]">
        {busy ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Signing in…
          </>
        ) : (
          "Sign in"
        )}
      </button>
    </form>
  );
}
