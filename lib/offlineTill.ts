import type { OfflineProfile } from "@/lib/offlinePass";

/**
 * The till's offline sign-in, on this computer (see lib/offlinePass.ts for the
 * server half).
 *
 * Kept in localStorage: for each person who signed in here with internet, their
 * till profile, their offline pass, and a scrambled check of their password
 * (PBKDF2, worked out in the browser). The password itself is never stored, so
 * nothing here can be read back as a password.
 *
 * Also kept: who is using the till now, or that it is locked. That lets a
 * cashier sign out and the next one sign in with no internet at all.
 */

const PEOPLE_KEY = "cw:till:people:v1";
const ACTIVE_KEY = "cw:till:active:v1";
const ITERATIONS = 150_000;
/** Most people a computer keeps. The ones signed in longest ago drop off. */
const MAX_PEOPLE = 40;

export type { OfflineProfile };

export interface StoredPerson extends OfflineProfile {
  salt: string;
  check: string;
  savedAt: number;
}

type Active = { orgId: string; userId: string } | { orgId: string; locked: true };

function readPeople(): Record<string, StoredPerson> {
  try {
    const raw = window.localStorage.getItem(PEOPLE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, StoredPerson>) : {};
  } catch {
    return {};
  }
}

function writePeople(people: Record<string, StoredPerson>) {
  try {
    const list = Object.values(people).sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_PEOPLE);
    window.localStorage.setItem(PEOPLE_KEY, JSON.stringify(Object.fromEntries(list.map((p) => [p.id, p]))));
  } catch {
    /* storage full or blocked: offline sign-in just won't be available */
  }
}

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function passwordCheck(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ITERATIONS },
    key,
    256,
  );
  return toBase64(bits);
}

/** Can this browser do offline sign-in at all? (Needs a secure page: https or localhost.) */
export function offlineSignInSupported(): boolean {
  return typeof window !== "undefined" && typeof crypto !== "undefined" && Boolean(crypto.subtle);
}

/** After a sign-in with internet: keep this person so they can sign in here offline. */
export async function rememberPerson(profile: OfflineProfile, password: string): Promise<void> {
  if (!offlineSignInSupported()) return;
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const check = await passwordCheck(password, saltBytes);
  const people = readPeople();
  people[profile.id] = { ...profile, salt: toBase64(saltBytes), check, savedAt: Date.now() };
  writePeople(people);
}

/** The till opened online: renew a known person's pass and details. */
export function refreshPerson(profile: OfflineProfile | null | undefined): void {
  if (!profile || typeof window === "undefined") return;
  const people = readPeople();
  const known = people[profile.id];
  if (!known) return;
  people[profile.id] = { ...known, ...profile, savedAt: Date.now() };
  writePeople(people);
}

export function getPerson(userId: string): StoredPerson | null {
  if (typeof window === "undefined") return null;
  return readPeople()[userId] ?? null;
}

/** People who can sign in to this till offline, most recent first. */
export function listPeople(orgId: string, branchId?: string | null): StoredPerson[] {
  if (typeof window === "undefined") return [];
  const now = Date.now();
  return Object.values(readPeople())
    .filter((p) => p.orgId === orgId && p.expiresAt > now && (!branchId || !p.branchId || p.branchId === branchId))
    .sort((a, b) => b.savedAt - a.savedAt);
}

/** Forget someone on this computer (their pass stopped working, for example). */
export function forgetPerson(userId: string): void {
  const people = readPeople();
  if (!people[userId]) return;
  delete people[userId];
  writePeople(people);
}

export type OfflineCheck =
  | { ok: true; person: StoredPerson }
  | { ok: false; reason: "unknown" | "wrong" | "expired" | "branch" | "unsupported" };

/**
 * Check a name or email and password on this computer, with no internet.
 * `branchId` is the branch this till sells for; someone tied to another branch
 * can't sell from this one's stock.
 */
export async function checkOffline(
  orgId: string,
  login: string,
  password: string,
  branchId?: string | null,
): Promise<OfflineCheck> {
  if (!offlineSignInSupported()) return { ok: false, reason: "unsupported" };
  const typed = login.trim().toLowerCase().replace(/\s+/g, " ");
  if (!typed || !password) return { ok: false, reason: "unknown" };
  const matches = Object.values(readPeople()).filter(
    (p) => (!orgId || p.orgId === orgId) && p.logins.some((l) => l.replace(/\s+/g, " ") === typed),
  );
  if (matches.length === 0) return { ok: false, reason: "unknown" };
  for (const person of matches) {
    let check: string;
    try {
      check = await passwordCheck(password, fromBase64(person.salt));
    } catch {
      return { ok: false, reason: "unsupported" };
    }
    if (check !== person.check) continue;
    if (person.expiresAt < Date.now()) return { ok: false, reason: "expired" };
    if (branchId && person.branchId && person.branchId !== branchId) return { ok: false, reason: "branch" };
    return { ok: true, person };
  }
  return { ok: false, reason: "wrong" };
}

export const OFFLINE_REASON_TEXT: Record<Exclude<OfflineCheck, { ok: true }>["reason"], string> = {
  unknown:
    "This name or email hasn't signed in on this computer with internet before. Sign in once with internet, then it works offline here.",
  wrong: "That name, email or password is not correct.",
  expired: "Your offline sign-in on this computer has run out (it lasts 7 days). Connect to the internet and sign in once to renew it.",
  branch: "You work at another branch, and this till sells that branch's stock. Use a till at your branch.",
  unsupported: "This browser can't check passwords offline. Connect to the internet to sign in.",
};

// ── Who is on the till now ──────────────────────────────────────────────────

export function readActive(orgId: string): Active | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_KEY);
    const a = raw ? (JSON.parse(raw) as Active) : null;
    return a && a.orgId === orgId ? a : null;
  } catch {
    return null;
  }
}

export function setActive(orgId: string, userId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY, JSON.stringify({ orgId, userId }));
  } catch {
    /* ignore */
  }
}

export function lockTill(orgId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY, JSON.stringify({ orgId, locked: true }));
  } catch {
    /* ignore */
  }
}

export function clearActive(): void {
  try {
    window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* ignore */
  }
}
