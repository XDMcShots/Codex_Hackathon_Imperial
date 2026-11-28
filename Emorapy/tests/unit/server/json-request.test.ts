import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import {
  maxJsonRequestBodyBytes,
  parseJsonRequestBody,
  parseOptionalJsonRequestBody,
} from "@/server/http/json-request";

function jsonRequest(body: BodyInit, headers: HeadersInit = {}) {
  return new NextRequest("https://emorapy.com/api/test", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

describe("parseJsonRequestBody", () => {
  it("parses a bounded JSON request", async () => {
    await expect(
      parseJsonRequestBody(jsonRequest('{"action":"save"}')),
    ).resolves.toEqual({ action: "save" });
  });

  it("rejects an oversized claimed length before JSON parsing", async () => {
    const request = jsonRequest("{}", {
      "content-length": String(maxJsonRequestBodyBytes + 1),
    });

    await expect(parseJsonRequestBody(request)).rejects.toMatchObject({
      code: "request_too_large",
      httpStatus: 413,
    });
  });

  it("rejects an oversized streamed body even when the claimed length is small", async () => {
    const request = jsonRequest(
      JSON.stringify({ text: "x".repeat(maxJsonRequestBodyBytes) }),
      { "content-length": "2" },
    );

    await expect(parseJsonRequestBody(request)).rejects.toMatchObject({
      code: "request_too_large",
      httpStatus: 413,
    });
  });

  it.each([
    ["invalid JSON", "{", {}],
    ["non-JSON content type", "{}", { "content-type": "text/plain" }],
  ])("rejects %s without exposing body content", async (_, body, headers) => {
    await expect(
      parseJsonRequestBody(jsonRequest(body, headers)),
    ).rejects.toMatchObject({ code: "invalid_request", httpStatus: 400 });
  });
});

describe("parseOptionalJsonRequestBody", () => {
  it("distinguishes an absent or zero-byte body from a JSON command", async () => {
    const absent = new NextRequest("https://emorapy.com/api/test", {
      method: "POST",
    });
    const zeroBytes = new NextRequest("https://emorapy.com/api/test", {
      method: "POST",
      body: "",
    });

    await expect(parseOptionalJsonRequestBody(absent)).resolves.toBeNull();
    await expect(parseOptionalJsonRequestBody(zeroBytes)).resolves.toBeNull();
    await expect(
      parseOptionalJsonRequestBody(jsonRequest('{"command":"new"}')),
    ).resolves.toEqual({ command: "new" });
  });

  it.each([
    ["invalid JSON", "{", {}],
    ["non-JSON content type", "{}", { "content-type": "text/plain" }],
  ])("rejects non-empty %s", async (_, body, headers) => {
    await expect(
      parseOptionalJsonRequestBody(jsonRequest(body, headers)),
    ).rejects.toMatchObject({ code: "invalid_request", httpStatus: 400 });
  });
});
