import { describe, it, expect } from "vitest";
import { poolConfig } from "../src/server/db/client";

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
