import { JWT } from "google-auth-library";
import type { Config } from "../config";

/**
 * Gmail, Drive and Sheets run as a Workspace service account with domain-wide
 * delegation, acting as GOOGLE_IMPERSONATE_USER (e.g. chris@larkinbuilders.com).
 * That lets cron read the bid inbox and file attachments with nobody signed in.
 */
export const WORKSPACE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/spreadsheets",
];

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

export function parseServiceAccount(b64: string): ServiceAccountKey {
  const json = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  if (!json.client_email || !json.private_key) throw new Error("Service account JSON is missing client_email/private_key");
  return json;
}

export function workspaceAuth(c: Config, scopes: string[] = WORKSPACE_SCOPES): JWT {
  if (!c.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 || !c.GOOGLE_IMPERSONATE_USER) {
    throw new Error("Google Workspace is not configured (GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 / GOOGLE_IMPERSONATE_USER)");
  }
  const key = parseServiceAccount(c.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64);
  return new JWT({ email: key.client_email, key: key.private_key, scopes, subject: c.GOOGLE_IMPERSONATE_USER });
}

/** Confirms delegation works for both Drive and Gmail. */
export async function testGoogleWorkspace(c: Config) {
  const auth = workspaceAuth(c);
  const drive = await auth.request<{ user?: { emailAddress?: string } }>({
    url: "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
  });
  const gmail = await auth.request<{ emailAddress?: string; historyId?: string }>({
    url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
  });
  return { driveUser: drive.data.user?.emailAddress, gmailUser: gmail.data.emailAddress };
}
