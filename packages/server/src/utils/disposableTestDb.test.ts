import { describe, it, expect } from "vitest";
import { disposableTestDbUrl } from "./disposableTestDb.js";

// Synthetic settings only. The guard is pure, so nothing here opens a connection.
const URL_OK = "postgresql://ci:ci@localhost:5432/culinaire_it";
const env = (over: Record<string, string> = {}) => ({ TENANT_IT: "1", DATABASE_URL: URL_OK, ...over });

describe("disposableTestDbUrl", () => {
  it("accepts the throwaway local database", () => {
    expect(disposableTestDbUrl(env())).toBe(URL_OK);
  });

  it.each<[string, Record<string, string>]>([
    ["no opt-in", { TENANT_IT: "" }],
    ["production NODE_ENV", { NODE_ENV: "production" }],
    ["production APP_ENV", { APP_ENV: "PROD" }],
    ["no URL", { DATABASE_URL: "" }],
    ["remote host, even with the dev opt-in", { DATABASE_URL: "postgresql://ci:ci@db.example.test:5432/culinaire_it", ALLOW_REMOTE_DEV_DB: "1" }],
    ["another local database", { DATABASE_URL: "postgresql://ci:ci@localhost:5432/culinaire" }],
    ["query parameters", { DATABASE_URL: `${URL_OK}?database=culinaire` }],
    ["a host list", { DATABASE_URL: "postgresql://ci:ci@localhost,db.example.test:5432/culinaire_it" }],
    ["no port", { DATABASE_URL: "postgresql://ci:ci@localhost/culinaire_it" }],
    ["no user", { DATABASE_URL: "postgresql://localhost:5432/culinaire_it" }],
    ["only a prefixed app URL", { DATABASE_URL: "", DEV_DATABASE_URL: URL_OK }],
  ])("rejects %s", (_label, over) => {
    expect(disposableTestDbUrl(env(over))).toBeNull();
  });
});
