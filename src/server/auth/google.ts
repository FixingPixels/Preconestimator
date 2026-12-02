import { OAuth2Client } from "google-auth-library";
import type { Config } from "../config";

/**
 * Only verified Google Workspace accounts on the company domain may sign in.
 * Both the `hd` (hosted domain) claim and the address itself must match, so a
 * personal Gmail account can't get in by any route.
 */
export function isAllowedAccount(
  claims: { email?: string; email_verified?: boolean; hd?: string },
  domain: string,
): boolean {
  const d = domain.toLowerCase();
  const email = claims.email?.toLowerCase() ?? "";
  return claims.email_verified === true && claims.hd?.toLowerCase() === d && email.endsWith(`@${d}`);
}

export function redirectUri(c: Config): string {
  return new URL("/auth/callback", c.APP_URL).toString();
}

function client(c: Config): OAuth2Client {
  if (!c.GOOGLE_OAUTH_CLIENT_ID || !c.GOOGLE_OAUTH_CLIENT_SECRET) {
    throw new Error("Google sign-in is not configured (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET)");
  }
  return new OAuth2Client({
    clientId: c.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: c.GOOGLE_OAUTH_CLIENT_SECRET,
    redirectUri: redirectUri(c),
  });
}

export function authUrl(c: Config, state: string): string {
  return client(c).generateAuthUrl({
    scope: ["openid", "email", "profile"],
    state,
    hd: c.ALLOWED_EMAIL_DOMAIN, // pre-selects the company account; enforced again on callback
    prompt: "select_account",
  });
}

export async function verifyCallback(c: Config, code: string) {
  const oauth = client(c);
  const { tokens } = await oauth.getToken(code);
  if (!tokens.id_token) throw new Error("Google did not return an ID token");
  const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: c.GOOGLE_OAUTH_CLIENT_ID });
  const payload = ticket.getPayload();
  if (!payload) throw new Error("Empty ID token");
  return payload;
}
