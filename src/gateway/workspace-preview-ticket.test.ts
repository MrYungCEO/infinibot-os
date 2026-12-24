import { describe, expect, it } from "vitest";

import { rewritePreviewText } from "../workspace/preview-proxy.js";
import { mintDocumentsTicket } from "./server-documents-http.js";
import { unwrapWorkspaceTicketUrl } from "./workspace-preview-ticket.js";

const FLEET = { FLEET_TENANT_ID: "t_123" } as NodeJS.ProcessEnv;

describe("unwrapWorkspaceTicketUrl", () => {
  const t = mintDocumentsTicket("user_1");
  const enc = encodeURIComponent(t);

  it("strips a valid ticket mount off a static preview path (hosted fleet)", () => {
    const r = unwrapWorkspaceTicketUrl(
      `/~wt/${enc}/api/workspace/preview/dir1/index.html?_n=2`,
      "GET",
      FLEET,
    );
    expect(r).toEqual({ url: "/api/workspace/preview/dir1/index.html?_n=2", mount: `/~wt/${enc}` });
  });

  it("works for the dev-server proxy and HEAD", () => {
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/${enc}/api/workspace/dev/dir1/`, "HEAD", FLEET)?.url,
    ).toBe("/api/workspace/dev/dir1/");
  });

  it("refuses self-host (no FLEET_TENANT_ID), writes, other routes, bad tickets and traversal", () => {
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/${enc}/api/workspace/preview/d/a.html`, "GET", {}),
    ).toBeNull();
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/${enc}/api/workspace/preview/d/a.html`, "POST", FLEET),
    ).toBeNull();
    expect(unwrapWorkspaceTicketUrl(`/~wt/${enc}/api/config`, "GET", FLEET)).toBeNull();
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/nope.sig/api/workspace/preview/d/a.html`, "GET", FLEET),
    ).toBeNull();
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/${enc}/api/workspace/preview/../../config`, "GET", FLEET),
    ).toBeNull();
    expect(unwrapWorkspaceTicketUrl(`/api/workspace/preview/d/a.html`, "GET", FLEET)).toBeNull();
  });

  it("refuses a ticket with no user", () => {
    const anon = encodeURIComponent(mintDocumentsTicket(undefined));
    expect(
      unwrapWorkspaceTicketUrl(`/~wt/${anon}/api/workspace/preview/d/a.html`, "GET", FLEET),
    ).toBeNull();
  });
});

describe("rewritePreviewText with a ticket mount", () => {
  it("moves every preview path under the mount so sub-resources carry the ticket", () => {
    const out = rewritePreviewText(
      `<html><head></head><body><script src="/src/main.ts"></script><img src="/logo.png"></body></html>`,
      "dir1",
      "text/html",
      "/~wt/abc",
    );
    expect(out).toContain(`<base href="/~wt/abc/api/workspace/dev/dir1/">`);
    expect(out).toContain(`src="/~wt/abc/api/workspace/dev/dir1/src/main.ts"`);
    expect(out).toContain(`src="/~wt/abc/api/workspace/dev/dir1/logo.png"`);
    expect(out).not.toMatch(/[^c]\/api\/workspace\/dev\/dir1\/logo/);
  });

  it("is unchanged without a mount", () => {
    const out = rewritePreviewText(`<img src="/logo.png">`, "dir1", "text/plain");
    expect(out).toBe(`<img src="/api/workspace/dev/dir1/logo.png">`);
  });
});
