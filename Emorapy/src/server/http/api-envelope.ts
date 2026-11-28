import { NextResponse } from "next/server";

import {
  type ApplicationError,
  toApplicationError,
} from "@/shared/contracts/application-error";

export type QueryEnvelope<TData> = Readonly<{
  data: TData;
  meta: Readonly<{
    schemaVersion: "v1";
    generatedAt: string;
  }>;
}>;

export type ErrorEnvelope = Readonly<{
  error: Readonly<{
    code: ApplicationError["code"];
    message: string;
    retryable: boolean;
    recoveryContractVersion: ApplicationError["recoveryContractVersion"];
    recoveryScope: ApplicationError["recoveryScope"];
    recoveryDisposition: ApplicationError["recoveryDisposition"];
    mayCauseAdditionalProviderExposure: boolean;
    requestId: string;
    currentVersion?: number;
    currentState?: string;
    availableActions?: readonly string[];
  }>;
}>;

export type CommandEnvelope<TData> = Readonly<{
  data: TData;
  receipt: Readonly<{
    operationId: string;
    commandType: string;
    targetId: string;
    resultingVersion: number;
    idempotencyStatus: "not_applicable" | "created" | "replayed";
    committedAt: string;
  }>;
}>;

export function queryResponse<TData>(
  data: TData,
): NextResponse<QueryEnvelope<TData>> {
  return NextResponse.json({
    data,
    meta: {
      schemaVersion: "v1",
      generatedAt: new Date().toISOString(),
    },
  });
}

export function errorResponse(error: unknown, requestId: string) {
  const applicationError = toApplicationError(error);

  const response = NextResponse.json<ErrorEnvelope>(
    {
      error: {
        code: applicationError.code,
        message: applicationError.message,
        retryable: applicationError.retryable,
        recoveryContractVersion: applicationError.recoveryContractVersion,
        recoveryScope: applicationError.recoveryScope,
        recoveryDisposition: applicationError.recoveryDisposition,
        mayCauseAdditionalProviderExposure:
          applicationError.mayCauseAdditionalProviderExposure,
        requestId,
        ...(applicationError.currentVersion === undefined
          ? {}
          : { currentVersion: applicationError.currentVersion }),
        ...(applicationError.currentState === undefined
          ? {}
          : { currentState: applicationError.currentState }),
        ...(applicationError.availableActions === undefined
          ? {}
          : { availableActions: applicationError.availableActions }),
      },
    },
    { status: applicationError.httpStatus },
  );

  if (applicationError.code === "unauthenticated") {
    response.headers.set("Cache-Control", "no-store");
  }

  return response;
}

export function commandResponse<TData>(
  data: TData,
  receipt: CommandEnvelope<TData>["receipt"],
): NextResponse<CommandEnvelope<TData>> {
  return NextResponse.json({ data, receipt });
}

export function privateNoStore<T extends NextResponse>(response: T): T {
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.append("Vary", "Cookie, X-Emorapy-Expected-Principal");
  return response;
}
