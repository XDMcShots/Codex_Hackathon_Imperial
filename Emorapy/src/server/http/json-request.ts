import type { NextRequest } from "next/server";

import { ApplicationError } from "@/shared/contracts/application-error";

export const maxJsonRequestBodyBytes = 64 * 1024;

function claimedBodyLength(request: NextRequest): number | null {
  const value = request.headers.get("content-length");
  if (value === null) return null;
  if (!/^\d+$/.test(value)) throw new ApplicationError("invalid_request");

  const length = Number(value);
  if (!Number.isSafeInteger(length)) {
    throw new ApplicationError("invalid_request");
  }

  return length;
}

async function readBoundedBody(
  request: NextRequest,
  allowAbsentBody = false,
): Promise<Uint8Array> {
  const claimedLength = claimedBodyLength(request);
  if (claimedLength !== null && claimedLength > maxJsonRequestBodyBytes) {
    throw new ApplicationError("request_too_large");
  }

  const reader = request.body?.getReader();
  if (!reader) {
    if (allowAbsentBody) return new Uint8Array();
    throw new ApplicationError("invalid_request");
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalBytes += value.byteLength;
      if (totalBytes > maxJsonRequestBodyBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApplicationError("request_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("invalid_request", { cause: error });
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function requireJsonContentType(request: NextRequest) {
  const contentType = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType && contentType !== "application/json") {
    throw new ApplicationError("invalid_request");
  }
}

function parseJsonBytes(body: Uint8Array): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ApplicationError("invalid_request", { cause: error });
  }
}

export async function parseJsonRequestBody(
  request: NextRequest,
): Promise<unknown> {
  requireJsonContentType(request);
  const body = await readBoundedBody(request);
  return parseJsonBytes(body);
}

export async function parseOptionalJsonRequestBody(
  request: NextRequest,
): Promise<unknown | null> {
  const body = await readBoundedBody(request, true);
  if (body.byteLength === 0) return null;
  requireJsonContentType(request);
  return parseJsonBytes(body);
}
