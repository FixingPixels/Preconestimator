import { describe, it, expect } from "vitest";
import { poolConfig } from "../src/server/db/client";
import { loadConfig } from "../src/server/config";

describe("poolConfig", () => {
  it("leaves a plain local URL unencrypted", () => {
    const c = poolConfig("postgres://u:p@localhost:5432/db");
    expect(c.ssl).toBeUndefined();
    expect(c.connectionString).toBe("postgres://u:p@localhost:5432/db");
  });

  it("encrypts when the URL says sslmode=require, without strict verification, and strips the URL param", () => {
    const c = poolConfig("postgres://u:p@db.example.com:5432/app?sslmode=require&application_name=bids");
    expect(c.ssl).toEqual({ rejectUnauthorized: false });
    expect(c.connectionString).toBe("postgres://u:p@db.example.com:5432/app?application_name=bids");
  });

  it("encrypts when DATABASE_SSL is set", () => {
    expect(poolConfig("postgres://u:p@h/db", { ssl: true }).ssl).toEqual({ rejectUnauthorized: false });
  });

  it("verifies the server certificate when a CA is supplied", () => {
    const c = poolConfig("postgres://u:p@h/db?sslmode=verify-full", { caCert: "PEM" });
    expect(c.ssl).toEqual({ ca: "PEM", rejectUnauthorized: true });
  });

  it("respects sslmode=disable", () => {
    expect(poolConfig("postgres://u:p@h/db?sslmode=disable").ssl).toBeUndefined();
  });
});

describe("connection from PG* variables", () => {
  it("lets node-postgres read PGHOST etc. when there is no URL", () => {
    expect(poolConfig(undefined)).toEqual({ ssl: undefined });
    expect(poolConfig(undefined, { ssl: true })).toEqual({ ssl: { rejectUnauthorized: false } });
  });

  it("accepts PG* variables instead of DATABASE_URL, and refuses neither", () => {
    expect(() =>
      loadConfig({ PGHOST: "localhost", PGDATABASE: "wcsbesvfqa", PGUSER: "wcsbesvfqa", PGPASSWORD: "x" }),
    ).not.toThrow();
    expect(() => loadConfig({ DATABASE_URL: "postgres://localhost/db" })).not.toThrow();
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
