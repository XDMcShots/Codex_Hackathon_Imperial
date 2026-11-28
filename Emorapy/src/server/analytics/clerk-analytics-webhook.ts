export function createClerkAnalyticsWebhook(
  options: Readonly<{
    enabled: () => boolean;
    signingSecret: () => string | undefined;
    verify: (request: Request, signingSecret: string) => Promise<unknown>;
    onUserCreated: (
      subject: string,
      occurredAt: string,
    ) => void | Promise<void>;
  }>,
) {
  const response = (status: number) =>
    new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  return async (request: Request) => {
    try {
      if (!options.enabled()) return response(404);
      const secret = options.signingSecret();
      if (!secret || !/^whsec_[A-Za-z0-9+/=_-]+$/.test(secret))
        return response(404);
      const signatureHeaders = new Headers({
        "content-type": "application/json",
      });
      for (const key of ["svix-id", "svix-timestamp", "svix-signature"]) {
        const value = request.headers.get(key);
        if (!value || value.length > 4096) return response(400);
        signatureHeaders.set(key, value);
      }
      const claimedLength = request.headers.get("content-length");
      if (
        claimedLength !== null &&
        (!/^\d+$/.test(claimedLength) || Number(claimedLength) > 65536)
      )
        return response(413);
      const reader = request.body?.getReader();
      if (!reader) return response(400);
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 65536) {
            await reader.cancel();
            return response(413);
          }
          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const verified = await options.verify(
        new Request("https://emorapy.invalid/webhook", {
          method: "POST",
          headers: signatureHeaders,
          body,
        }),
        secret,
      );
      if (typeof verified !== "object" || verified === null)
        return response(400);
      const event = verified as { type?: unknown; data?: unknown };
      if (event.type !== "user.created") return response(204);
      if (typeof event.data !== "object" || event.data === null)
        return response(400);
      const data = event.data as { id?: unknown; created_at?: unknown };
      if (
        typeof data.id !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(data.id) ||
        typeof data.created_at !== "number" ||
        !Number.isSafeInteger(data.created_at) ||
        data.created_at < 0
      )
        return response(400);
      const time = new Date(data.created_at);
      if (!Number.isFinite(time.getTime())) return response(400);
      try {
        await options.onUserCreated(data.id, time.toISOString());
      } catch {
        // A verified signup is independent from optional analytics delivery.
      }
      return response(204);
    } catch {
      return response(400);
    }
  };
}
