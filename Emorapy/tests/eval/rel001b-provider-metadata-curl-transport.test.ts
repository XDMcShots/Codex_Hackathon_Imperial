import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { executeMetadataCurlProbe } from "../../scripts/evaluation/rel001b-provider-metadata-curl-transport";

const servers: Server[] = [];

async function endpoint(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing_address");
  return `http://127.0.0.1:${address.port}/v1/models/gpt-5.6-luna`;
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

describe("REL-001B content-safe curl metadata transport", () => {
  it("returns a content-safe success receipt without leaking credentials", async () => {
    const url = await endpoint((request, response) => {
      expect(request.headers.authorization).toBe("Bearer test-secret-value");
      expect(request.headers["openai-organization"]).toBe("org-Test123");
      expect(request.headers["openai-project"]).toBe("proj_Test123");
      response.setHeader("content-type", "application/json");
      response.setHeader("x-request-id", "req_test_001");
      response.end(JSON.stringify({ id: "gpt-5.6-luna", object: "model" }));
    });
    const result = await executeMetadataCurlProbe({
      endpoint: url,
      apiKey: "test-secret-value",
      organizationId: "org-Test123",
      projectId: "proj_Test123",
      allowLoopbackHttp: true,
    });
    expect(result).toMatchObject({
      outcome: "completed",
      status: 200,
      modelValid: true,
      objectValid: true,
      requestIdPresent: true,
      reasonCode: null,
    });
    expect(JSON.stringify(result)).not.toContain("test-secret-value");
    expect(JSON.stringify(result)).not.toContain("req_test_001");
  });

  it("fails closed on a wrong model contract", async () => {
    const url = await endpoint((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: "gpt-5.6-sol", object: "model" }));
    });
    await expect(
      executeMetadataCurlProbe({
        endpoint: url,
        apiKey: "test-secret-value",
        organizationId: "org-Test123",
        projectId: "proj_Test123",
        allowLoopbackHttp: true,
      }),
    ).resolves.toMatchObject({
      outcome: "failed",
      modelValid: false,
      reasonCode: "metadata_contract_invalid",
    });
  });

  it("returns unknown delivery on a bounded timeout", async () => {
    const url = await endpoint(() => undefined);
    await expect(
      executeMetadataCurlProbe({
        endpoint: url,
        apiKey: "test-secret-value",
        organizationId: "org-Test123",
        projectId: "proj_Test123",
        timeoutSeconds: 1,
        allowLoopbackHttp: true,
      }),
    ).resolves.toMatchObject({
      outcome: "delivery_unknown",
      status: null,
      reasonCode: "metadata_timeout",
    });
  });

  it("rejects noncanonical external endpoints before curl", async () => {
    await expect(
      executeMetadataCurlProbe({
        endpoint: "https://example.com/v1/models/gpt-5.6-luna",
        apiKey: "test-secret-value",
        organizationId: "org-Test123",
        projectId: "proj_Test123",
      }),
    ).rejects.toThrow("metadata_endpoint_not_allowed");
  });
});
