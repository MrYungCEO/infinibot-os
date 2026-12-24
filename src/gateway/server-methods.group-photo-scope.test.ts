import { describe, expect, it } from "vitest";

import { authorizeGatewayMethod } from "./server-methods.js";

const client = (scopes: string[]) => ({ connect: { role: "operator", scopes } }) as never;

describe("group photo permissions", () => {
  it("setting / clearing a group photo needs operator.admin (owner/admin), not just write", () => {
    for (const m of ["groupchat.photo.set", "groupchat.photo.clear"]) {
      expect(
        authorizeGatewayMethod(m, client(["operator.read", "operator.write"]))?.message,
      ).toMatch(/operator\.admin/);
      expect(authorizeGatewayMethod(m, client(["operator.admin"]))).toBeNull();
    }
  });
  it("reading a group photo is a read method", () => {
    expect(authorizeGatewayMethod("groupchat.photo.get", client(["operator.read"]))).toBeNull();
    expect(authorizeGatewayMethod("groupchat.photo.get", client([]))?.message).toMatch(
      /operator\.read/,
    );
  });
});
