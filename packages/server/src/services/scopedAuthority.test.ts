import { describe, it, expect, vi } from "vitest";

const rows = vi.fn();
vi.mock("../db/index.js", () => {
  const chain = { from: () => chain, innerJoin: () => chain, leftJoin: () => chain, where: () => rows() };
  return { db: { select: () => chain } };
});

import { withCurrentAuthority } from "./scopedAuthority.js";

const claims = { roles: ["Paid Subscriber"], permissions: ["purchasing:submit", "inventory:count"] };

describe("withCurrentAuthority", () => {
  it("drops submit when the Paid Subscriber role has lost its live link", async () => {
    rows.mockResolvedValue([{ status: "active", roleName: "Paid Subscriber", key: null }]);
    expect((await withCurrentAuthority(1, claims)).permissions).toEqual(["inventory:count"]);
  });

  it("drops every scoped key for an account that is not active", async () => {
    rows.mockResolvedValue([{ status: "suspended", roleName: "Paid Subscriber", key: "purchasing:submit" }]);
    expect((await withCurrentAuthority(1, claims)).permissions).toEqual(["inventory:count"]);
  });
});
