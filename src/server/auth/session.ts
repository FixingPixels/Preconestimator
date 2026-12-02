import crypto from "node:crypto";
import { eq, and, gt, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { sessions, users } from "../db/schema";

export const SESSION_COOKIE = "lb_session";
export const SESSION_DAYS = 30;

export type User = typeof users.$inferSelect;

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export async function createSession(db: Db, userId: number): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions).values({ tokenHash: hash(token), userId, expiresAt });
  // Opportunistic cleanup of expired sessions.
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  return { token, expiresAt };
}

export async function userForSession(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hash(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0]?.user ?? null;
}

export async function deleteSession(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hash(token)));
}

/** Create the user on first sign-in; refresh name/picture after that. */
export async function upsertUser(
  db: Db,
  profile: { email: string; name?: string | null; pictureUrl?: string | null },
): Promise<User> {
  const email = profile.email.toLowerCase();
  const [user] = await db
    .insert(users)
    .values({ email, name: profile.name ?? null, pictureUrl: profile.pictureUrl ?? null, lastLoginAt: new Date() })
    .onConflictDoUpdate({
      target: users.email,
      set: { name: profile.name ?? null, pictureUrl: profile.pictureUrl ?? null, lastLoginAt: new Date() },
    })
    .returning();
  return user;
}
