import "server-only";

import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

import { prisma } from "./db";
import { effectivePermissions, canReprint, hasPermission } from "./permissions";
import {
  DEFAULT_OFFLINE_SIGNIN_DAYS,
  OFFLINE_SIGNIN_DAY_CHOICES,
  PERMISSIONS,
  SEES_ALL_DEPARTMENTS,
  isDepartment,
  type Department,
} from "./constants";
import { canReturnSale } from "./saleReturn";

/**
 * Offline till sign-in.
 *
 * When someone signs in with the internet, the server hands their computer an
 * "offline pass": a signed note saying "this person, at this business, may use
 * the till on this computer until <date>". The computer keeps it next to a
 * scrambled check of the password (worked out in the browser; the password
 * itself is never stored). With no internet, the till checks a typed password
 * against that, on the computer, and lets the person in at once.
 *
 * The pass is what makes their offline sales count as theirs when the internet
 * comes back: each queued sale carries it, and the server reads the cashier
 * from it. It also lets the till get a normal session back without asking for
 * the password again.
 *
 * Limits that keep it safe:
 *   - Only for people who may sell (pos.sell), and only for the till.
 *   - It ends after the shop's chosen number of days (Settings, Till; 30 unless
 *     changed). Opening the till online renews it.
 *   - A password change or reset ends it at once (the pass carries a stamp of
 *     the password, and the server compares it).
 *   - A deactivated person can't use it to get a session back. Sales they made
 *     offline before that still record, because the money was taken.
 */

/** Used when a shop has no setting of its own (Settings, Till). */
export const OFFLINE_PASS_DAYS = DEFAULT_OFFLINE_SIGNIN_DAYS;
const ISSUER = "coderswurld-inventory";
const AUDIENCE = "cw-offline-till";

function secretKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET is missing or too short.");
  return new TextEncoder().encode(secret);
}

/** A short fingerprint of the stored password hash. Changes when the password does. */
function passwordStamp(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 16);
}

export interface OfflinePassClaims {
  sub: string;
  org: string;
  br: string | null;
  pv: string;
  exp: number;
}

export async function verifyOfflinePass(token: unknown, graceSeconds = 0): Promise<OfflinePassClaims | null> {
  if (typeof token !== "string" || token.length > 2000) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ["HS256"],
      clockTolerance: graceSeconds,
    });
    if (payload.typ !== "offline" || typeof payload.sub !== "string" || typeof payload.org !== "string") return null;
    if (typeof payload.pv !== "string" || typeof payload.exp !== "number") return null;
    return {
      sub: payload.sub,
      org: payload.org,
      br: typeof payload.br === "string" ? payload.br : null,
      pv: payload.pv,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

/** What the till may do for this person. Same rules as the online till. */
export interface TillPermissions {
  discount: boolean;
  creditSale: boolean;
  priceOverride: boolean;
  reprint: boolean;
  returnSale: boolean;
  /** Add a new product from the till (works offline too). */
  createProduct: boolean;
  /** See and enter cost prices. */
  seeCost: boolean;
  /** Record goods received from a supplier (works offline too). */
  receiveGoods: boolean;
  /** Pay a supplier while receiving. */
  payPurchase: boolean;
}

export function tillPermissions(user: { role: string; permissions: ReturnType<typeof effectivePermissions> }): TillPermissions {
  return {
    discount: hasPermission(user, PERMISSIONS.POS_DISCOUNT),
    creditSale: hasPermission(user, PERMISSIONS.POS_CREDIT_SALE),
    priceOverride: hasPermission(user, PERMISSIONS.POS_PRICE_OVERRIDE),
    reprint: canReprint(user),
    returnSale: canReturnSale(user),
    createProduct: hasPermission(user, PERMISSIONS.PRODUCTS_CREATE),
    seeCost: hasPermission(user, PERMISSIONS.PRODUCTS_COST_VIEW),
    receiveGoods: hasPermission(user, PERMISSIONS.PURCHASES_MANAGE),
    payPurchase: hasPermission(user, PERMISSIONS.PURCHASES_PAY),
  };
}

/** Everything the computer keeps for one person, apart from the password check. */
export interface OfflineProfile {
  id: string;
  orgId: string;
  name: string;
  role: string;
  /** Lower-case email and sign-in name, either of which may be typed. */
  logins: string[];
  /** Branch they work at; null when they may work at any branch. */
  branchId: string | null;
  department: Department | null;
  permissions: TillPermissions;
  pass: string;
  /** When the pass ends (ms since 1970). */
  expiresAt: number;
  /** How many days a pass lasts at this shop, for the messages on the till. */
  days: number;
}

/**
 * Build a fresh pass and profile for a person, or null when they can't use the
 * till (no selling permission, inactive, or the business isn't active).
 */
export async function offlineProfile(userId: string): Promise<OfflineProfile | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      loginName: true,
      role: true,
      permissions: true,
      department: true,
      branchId: true,
      isActive: true,
      passwordHash: true,
      organizationId: true,
      organization: {
        select: { status: true, settings: { select: { departmentsEnabled: true, offlineSignInDays: true } } },
      },
    },
  });
  if (!user || !user.isActive || user.organization.status !== "ACTIVE") return null;
  const chosen = user.organization.settings?.offlineSignInDays;
  const days = (OFFLINE_SIGNIN_DAY_CHOICES as readonly number[]).includes(chosen ?? -1) ? chosen! : OFFLINE_PASS_DAYS;
  const permissions = effectivePermissions(user.role, user.permissions);
  const carrier = { role: user.role, permissions };
  if (!hasPermission(carrier, PERMISSIONS.POS_SELL)) return null;

  const now = Math.floor(Date.now() / 1000);
  const exp = now + days * 24 * 60 * 60;
  const pass = await new SignJWT({
    typ: "offline",
    org: user.organizationId,
    br: user.branchId ?? undefined,
    pv: passwordStamp(user.passwordHash),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(secretKey());

  const logins = [user.email, user.loginName]
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((x) => x.trim().toLowerCase());

  return {
    id: user.id,
    orgId: user.organizationId,
    name: user.name,
    role: user.role,
    logins: [...new Set(logins)],
    branchId: user.branchId,
    department:
      user.organization.settings?.departmentsEnabled &&
      !SEES_ALL_DEPARTMENTS.includes(user.role) &&
      isDepartment(user.department)
        ? user.department
        : null,
    permissions: tillPermissions(carrier),
    pass,
    expiresAt: exp * 1000,
    days,
  };
}

/**
 * The person a pass belongs to, if it is still good for getting a session back:
 * signed by us, not expired, same password, person active, business active.
 */
export async function userForResume(token: unknown) {
  const claims = await verifyOfflinePass(token);
  if (!claims) return null;
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    select: {
      id: true,
      organizationId: true,
      branchId: true,
      isActive: true,
      mustChangePassword: true,
      passwordHash: true,
      organization: { select: { status: true } },
    },
  });
  if (!user || user.organizationId !== claims.org || !user.isActive) return null;
  if (user.organization.status !== "ACTIVE" || user.mustChangePassword) return null;
  if (passwordStamp(user.passwordHash) !== claims.pv) return null;
  return { ...user, br: claims.br };
}

/**
 * Who made a sale sent with a pass. Used only to say whose sale it is and what
 * they were allowed to do at the till: the signature, the business and the
 * person must match. A person deactivated since still gets their offline sales
 * recorded under their own name.
 */
export async function sellerFromPass(token: unknown, orgId: string) {
  // A sale made on the pass's last day may reach the server days later.
  const claims = await verifyOfflinePass(token, 30 * 24 * 60 * 60);
  if (!claims || claims.org !== orgId) return null;
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    select: {
      id: true,
      name: true,
      role: true,
      permissions: true,
      department: true,
      organizationId: true,
      organization: { select: { settings: { select: { departmentsEnabled: true } } } },
    },
  });
  if (!user || user.organizationId !== orgId) return null;
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    permissions: effectivePermissions(user.role, user.permissions),
    department:
      user.organization.settings?.departmentsEnabled &&
      !SEES_ALL_DEPARTMENTS.includes(user.role) &&
      isDepartment(user.department)
        ? (user.department as Department)
        : null,
  };
}
