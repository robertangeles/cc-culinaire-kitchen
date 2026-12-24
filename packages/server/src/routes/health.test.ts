import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { healthRouter } from "./health.js";

async function getHealth() {
  const app = express().use("/api/health", healthRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    return await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  } finally {
    server.close();
  }
}

describe("GET /api/health commit", () => {
  const original = process.env.RENDER_GIT_COMMIT;
  afterEach(() => {
    if (original === undefined) delete process.env.RENDER_GIT_COMMIT;
    else process.env.RENDER_GIT_COMMIT = original;
  });

  it("returns the first 12 characters of RENDER_GIT_COMMIT, or unknown when unset", async () => {
    process.env.RENDER_GIT_COMMIT = "0123456789abcdef0123456789abcdef01234567";
    expect((await getHealth()).commit).toBe("0123456789ab");
    delete process.env.RENDER_GIT_COMMIT;
    expect((await getHealth()).commit).toBe("unknown");
  });
});
