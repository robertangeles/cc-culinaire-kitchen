import { describe, it, expect, vi, afterEach } from "vitest";

const { unsafe, end, postgres } = vi.hoisted(() => {
  const unsafe = vi.fn();
  const end = vi.fn();
  return { unsafe, end, postgres: vi.fn(() => ({ unsafe, end })) };
});
vi.mock("postgres", () => ({ default: postgres }));
vi.mock("dotenv", () => ({ config: vi.fn() }));

import setup from "./preferredSupplierTrigger.js";

const TEST_DB = "postgresql://ci:ci@localhost:5432/culinaire_it";

function env(overrides: Record<string, string> = {}): void {
  const values = {
    TENANT_IT: "1",
    NODE_ENV: "test",
    APP_ENV: "dev",
    DATABASE_URL: TEST_DB,
    // applyEnvPrefix copies <APP_ENV>_DATABASE_URL over DATABASE_URL.
    DEV_DATABASE_URL: "",
    PROD_DATABASE_URL: "",
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("preferred-supplier trigger test setup", () => {
  it.each<[string, Record<string, string>]>([
    ["NODE_ENV=production", { NODE_ENV: "production" }],
    ["APP_ENV=prod", { APP_ENV: "prod" }],
    ["an unknown APP_ENV", { APP_ENV: "staging" }],
    ["local culinaire_kitchen_dev", { DEV_DATABASE_URL: "postgresql://ci:ci@localhost:5432/culinaire_kitchen_dev" }],
    ["a remote host", { DATABASE_URL: "postgresql://ci:ci@db.example.invalid:5432/culinaire_it" }],
    ["a database override in the query", { DATABASE_URL: `${TEST_DB}?database=culinaire_kitchen_dev` }],
    ["no database URL", { DATABASE_URL: "" }],
    ["an unparseable URL", { DATABASE_URL: "not a url" }],
  ])("refuses %s before creating a client", async (_name, overrides) => {
    env(overrides);
    await expect(setup()).rejects.toThrow("Refusing test trigger setup");
    expect(postgres).not.toHaveBeenCalled();
  });

  it("applies the trigger to the local test database and closes its client", async () => {
    env();
    await setup();
    expect(unsafe).toHaveBeenCalledTimes(4);
    expect(end).toHaveBeenCalledOnce();
  });
});
