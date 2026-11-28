"use client";

import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";

import {
  analyticsPublicConfigurationSchema,
  disabledAnalyticsPublicConfiguration,
  type AnalyticsPublicConfiguration,
} from "@/shared/contracts/analytics-public-configuration";

const runtimeAnalyticsPathnames = new Set(["/privacy"]);
const runtimeAnalyticsConfigurationPath = "/api/analytics/public-config";
const configurationTimeoutMs = 2_500;

export type RuntimeAnalyticsSnapshot = Readonly<{
  pathname: string;
  configuration: AnalyticsPublicConfiguration;
}>;

const RuntimeAnalyticsContext = createContext<RuntimeAnalyticsSnapshot | null>(
  null,
);

export function isRuntimeAnalyticsPath(pathname: unknown): pathname is string {
  return (
    typeof pathname === "string" && runtimeAnalyticsPathnames.has(pathname)
  );
}

export async function requestRuntimeAnalyticsConfiguration(
  pathname: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<AnalyticsPublicConfiguration | null> {
  if (!isRuntimeAnalyticsPath(pathname)) return null;

  try {
    const requestInit: RequestInit = {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    };
    if (signal) requestInit.signal = signal;

    const response = await fetchImpl(
      runtimeAnalyticsConfigurationPath,
      requestInit,
    );
    if (!response.ok) return null;

    const envelope: unknown = await response.json();
    if (typeof envelope !== "object" || envelope === null) return null;
    const result = analyticsPublicConfigurationSchema.safeParse(
      (envelope as { data?: unknown }).data,
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function useRuntimeAnalyticsSnapshot(): RuntimeAnalyticsSnapshot | null {
  return useContext(RuntimeAnalyticsContext);
}

type Props = Readonly<{ children: ReactNode }>;

export function RuntimeAnalyticsProvider({ children }: Props) {
  const [snapshot, setSnapshot] = useState<RuntimeAnalyticsSnapshot | null>(
    null,
  );
  const publishSnapshot = useCallback(
    (nextSnapshot: RuntimeAnalyticsSnapshot | null) => {
      setSnapshot(nextSnapshot);
    },
    [],
  );
  return (
    <RuntimeAnalyticsContext.Provider value={snapshot}>
      {children}
      <Suspense fallback={null}>
        <RuntimeAnalyticsRoute onSnapshot={publishSnapshot} />
      </Suspense>
    </RuntimeAnalyticsContext.Provider>
  );
}

type RuntimeAnalyticsRouteProps = Readonly<{
  onSnapshot(snapshot: RuntimeAnalyticsSnapshot | null): void;
}>;

function RuntimeAnalyticsRoute({ onSnapshot }: RuntimeAnalyticsRouteProps) {
  const pathname = usePathname();

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    queueMicrotask(() => {
      if (!active) return;
      onSnapshot(null);
      if (!isRuntimeAnalyticsPath(pathname)) return;
      onSnapshot({
        pathname,
        configuration: disabledAnalyticsPublicConfiguration,
      });

      timeoutId = globalThis.setTimeout(
        () => controller.abort(),
        configurationTimeoutMs,
      );
      void requestRuntimeAnalyticsConfiguration(
        pathname,
        globalThis.fetch,
        controller.signal,
      )
        .then((configuration) => {
          if (!active || controller.signal.aborted || configuration === null) {
            return;
          }
          onSnapshot({ pathname, configuration });
        })
        .finally(() => {
          if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
        });
    });

    return () => {
      active = false;
      controller.abort();
      if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
    };
  }, [onSnapshot, pathname]);

  return null;
}
