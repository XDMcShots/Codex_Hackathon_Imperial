import { createHmac } from "node:crypto";
import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { createClerkAnalyticsWebhook } from "@/server/analytics/clerk-analytics-webhook";

const raw =
  '{"type":"user.created", "data":{"id":"user_fictional_a","created_at":1792713600000,"email_addresses":["do-not-project"]}}';
function request(body = raw, extra: Record<string, string> = {}) {
  return new Request("https://emorapy.invalid/api/webhooks/clerk-analytics", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": "msg_fictional",
      "svix-timestamp": "1792713600",
      "svix-signature": "v1,fictional",
      ...extra,
    },
    body,
  });
}
function harness() {
  const verify = vi.fn<(request: Request, secret: string) => Promise<unknown>>(
    async () => JSON.parse(raw),
  );
  const onUserCreated = vi.fn();
  const signingSecret = vi.fn(() => "whsec_fictional");
  const enabled = vi.fn(() => true);
  const handle = createClerkAnalyticsWebhook({
    verify,
    onUserCreated,
    signingSecret,
    enabled,
  });
  return { verify, onUserCreated, signingSecret, enabled, handle };
}
describe("[EMO-ANA-CLERK-001][NFR-PRIV-002] signed account creation source", () => {
  it("qualifies the installed Clerk signature verifier with a fictional signed raw body", async () => {
    const secretBytes = Buffer.from("fictional-clerk-webhook-secret-only");
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secretBytes)
      .update(`msg_fictional.${timestamp}.${raw}`)
      .digest("base64");
    const onUserCreated = vi.fn();
    const handle = createClerkAnalyticsWebhook({
      enabled: () => true,
      signingSecret: () => `whsec_${secretBytes.toString("base64")}`,
      verify: (req, signingSecret) =>
        verifyWebhook(new NextRequest(req), { signingSecret }),
      onUserCreated,
    });
    const headers = {
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    };
    expect((await handle(request(raw, headers))).status).toBe(204);
    expect(onUserCreated).toHaveBeenCalledTimes(1);
    expect((await handle(request(`${raw} `, headers))).status).toBe(400);
    expect(onUserCreated).toHaveBeenCalledTimes(1);
  });
  it("verifies the exact bounded raw body before projecting only subject and provider time", async () => {
    const h = harness();
    expect((await h.handle(request())).status).toBe(204);
    expect(h.verify).toHaveBeenCalledTimes(1);
    expect(await h.verify.mock.calls[0]![0].text()).toBe(raw);
    expect(h.verify.mock.calls[0]![1]).toBe("whsec_fictional");
    expect(h.onUserCreated).toHaveBeenCalledExactlyOnceWith(
      "user_fictional_a",
      "2026-10-23T00:00:00.000Z",
    );
  });
  it("does not read a secret, body or verifier when disabled", async () => {
    const h = harness();
    h.enabled.mockReturnValue(false);
    const req = request();
    const read = vi.spyOn(req, "body", "get").mockImplementation(() => {
      throw new Error("body must stay unread");
    });
    expect((await h.handle(req)).status).toBe(404);
    expect(h.signingSecret).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(h.verify).not.toHaveBeenCalled();
  });
  it("rejects absent secret/signature and over-limit raw bodies without verification", async () => {
    const h = harness();
    h.signingSecret.mockReturnValueOnce(undefined as unknown as string);
    expect((await h.handle(request())).status).toBe(404);
    expect(
      (await h.handle(request(raw, { "svix-signature": "" }))).status,
    ).toBe(400);
    expect((await h.handle(request("x".repeat(65537)))).status).toBe(413);
    expect(
      (await h.handle(request(raw, { "content-length": "65537" }))).status,
    ).toBe(413);
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.onUserCreated).not.toHaveBeenCalled();
  });
  it("rejects forged signatures without projecting or logging provider payloads", async () => {
    const h = harness();
    h.verify.mockRejectedValue(new Error("sensitive diagnostic"));
    expect((await h.handle(request())).status).toBe(400);
    expect(h.onUserCreated).not.toHaveBeenCalled();
  });
  it("ignores non-created events and rejects malformed authoritative creation fields", async () => {
    const h = harness();
    h.verify.mockResolvedValueOnce({
      type: "user.updated",
      data: { id: "user_fictional_a" },
    });
    expect((await h.handle(request())).status).toBe(204);
    for (const data of [
      { id: "raw email@example.test", created_at: 1792713600000 },
      { id: "user_a", created_at: "now" },
      { id: "user_a", created_at: -1 },
    ]) {
      h.verify.mockResolvedValueOnce({ type: "user.created", data });
      expect((await h.handle(request())).status).toBe(400);
    }
    expect(h.onUserCreated).not.toHaveBeenCalled();
  });
  it("acknowledges a verified source even when optional analytics fails", async () => {
    const h = harness();
    h.onUserCreated.mockRejectedValue(new Error("provider unavailable"));
    expect((await h.handle(request())).status).toBe(204);
  });
});
