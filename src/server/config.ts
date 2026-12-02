import { z } from "zod";

/**
 * All runtime settings come from environment variables (Velocity dashboard →
 * Environment Variables in production, `.env` locally). Cron jobs must source
 * them with `. /etc/profile` first; see docs/DEPLOYMENT.md.
 */
const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const bool = z
  .string()
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_URL: z.string().url().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** Encrypt the database connection. Implied when the URL has sslmode=require. */
  DATABASE_SSL: bool,
  /** Optional: the database CA certificate (PEM, base64) to verify the server against. */
  DATABASE_CA_CERT_BASE64: optional,

  // Sign-in
  ALLOWED_EMAIL_DOMAIN: z.string().default("larkinbuilders.com"),
  GOOGLE_OAUTH_CLIENT_ID: optional,
  GOOGLE_OAUTH_CLIENT_SECRET: optional,
  /** Development only: skip Google sign-in and act as this user. Ignored in production. */
  AUTH_DEV_USER: optional,

  // Google Workspace APIs (Gmail, Drive, Sheets) via a service account with domain-wide delegation
  GOOGLE_SERVICE_ACCOUNT_JSON_BASE64: optional,
  GOOGLE_IMPERSONATE_USER: optional,

  // JobTread
  JOBTREAD_GRANT_KEY: optional,
  JOBTREAD_ORG_ID: z.string().default("22PfTbVLVETa"),

  // Claude
  ANTHROPIC_API_KEY: optional,
  CLAUDE_MODEL: z.string().default("claude-opus-5-5"),

  // Background tasks
  TICK_BUDGET_SECONDS: z.coerce.number().int().min(5).max(280).default(50),
  TASK_LEASE_SECONDS: z.coerce.number().int().min(30).default(300),
  TIMEZONE: z.string().default("America/New_York"),
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}

export function config(): Config {
  cached ??= loadConfig();
  return cached;
}

/** Which integrations have credentials. Never exposes the values themselves. */
export function integrationStatus(c: Config = config()) {
  return {
    googleSignIn: Boolean(c.GOOGLE_OAUTH_CLIENT_ID && c.GOOGLE_OAUTH_CLIENT_SECRET),
    googleWorkspace: Boolean(c.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 && c.GOOGLE_IMPERSONATE_USER),
    jobtread: Boolean(c.JOBTREAD_GRANT_KEY),
    claude: Boolean(c.ANTHROPIC_API_KEY),
  };
}
