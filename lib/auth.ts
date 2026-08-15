import { createHmac, scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { get, run, uid } from "./db";

// ponytail: HMAC-signed cookie instead of a session table + auth library.
// Stateless, stdlib only. Add a revocation table if you ever need force-logout.
const SECRET = process.env.AUTH_SECRET || "dev-only-insecure-secret";
const COOKIE = "ge_session";

export type User = {
  id: string;
  email: string;
  studio_name: string;
  credits: number;
  plan: string;
};

const sign = (v: string) =>
  createHmac("sha256", SECRET).update(v).digest("base64url");

function hashPw(pw: string, salt = randomBytes(16).toString("hex")) {
  return `${salt}:${scryptSync(pw, salt, 64).toString("hex")}`;
}

function verifyPw(pw: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, "hex");
  const b = scryptSync(pw, salt, 64);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signup(email: string, pw: string, studio: string): User {
  email = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Invalid email");
  if (pw.length < 8) throw new Error("Password must be at least 8 characters");
  if (get("SELECT id FROM users WHERE email = ?", email))
    throw new Error("That email already runs a studio here");
  const id = uid("usr");
  run(
    "INSERT INTO users (id, email, pw_hash, studio_name, credits, plan, created_at) VALUES (?,?,?,?,?,?,?)",
    id,
    email,
    hashPw(pw),
    studio.trim() || "Untitled Studio",
    500,
    "indie",
    Date.now(),
  );
  return userById(id)!;
}

export function login(email: string, pw: string): User {
  const row = get<any>(
    "SELECT * FROM users WHERE email = ?",
    email.trim().toLowerCase(),
  );
  if (!row || !verifyPw(pw, row.pw_hash)) throw new Error("Wrong email or password");
  return userById(row.id)!;
}

export const userById = (id: string) =>
  get<User>(
    "SELECT id, email, studio_name, credits, plan FROM users WHERE id = ?",
    id,
  );

/**
 * A short-lived grant for /api/play, carried in the URL PATH rather than a
 * cookie.
 *
 * The generated game is model-written JavaScript, so it is served into a
 * sandbox with an opaque origin - it must not be able to reach the studio's
 * own API with the player's session. The cost of that opaque origin is that
 * the browser will not attach a SameSite cookie to anything the game loads:
 * with cookie auth, every sprite and mp3 inside the game 404s (measured, not
 * assumed). A token in the path is inherited by every relative URL the game
 * asks for, so index.html, hero.png and game.js all authenticate themselves
 * with no ambient authority to steal.
 */
export const playToken = (projectId: string, ttlMs = 12 * 3600_000) => {
  // The expiry is BUCKETED, not "now + ttl", so the same project yields the
  // same token all window long. With a moving expiry the poll minted a fresh
  // URL every 1.2 seconds; React saw a new iframe src each time and the game
  // was navigated away mid-load, restarting ~50 times a minute and never
  // painting a frame. A play link has to be a stable string to be usable at
  // all. Bucket + 2 leaves between one and two full windows of validity.
  const exp = (Math.floor(Date.now() / ttlMs) + 2) * ttlMs;
  return `${exp}.${sign(`play:${projectId}:${exp}`)}`;
};

export function playTokenOk(projectId: string, token: string): boolean {
  const i = String(token).lastIndexOf(".");
  if (i < 0) return false;
  const exp = Number(token.slice(0, i));
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expect = sign(`play:${projectId}:${exp}`);
  const mac = token.slice(i + 1);
  return mac.length === expect.length && timingSafeEqual(Buffer.from(mac), Buffer.from(expect));
}

export async function setSession(userId: string) {
  const jar = await cookies();
  jar.set(COOKIE, `${userId}.${sign(userId)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearSession() {
  (await cookies()).delete(COOKIE);
}

export async function currentUser(): Promise<User | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const i = raw.lastIndexOf(".");
  if (i < 0) return null;
  const id = raw.slice(0, i);
  const mac = raw.slice(i + 1);
  const expect = sign(id);
  if (
    mac.length !== expect.length ||
    !timingSafeEqual(Buffer.from(mac), Buffer.from(expect))
  )
    return null;
  return userById(id) ?? null;
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) throw new Error("UNAUTHORIZED");
  return u;
}
