"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { invalidateAuthenticatedPage } from "@/features/session/invalidate-authenticated-page";

import {
  registryCollections,
  registryCollectionCopy,
  type RegistryCollection,
  type RegistryPage,
} from "@/shared/contracts/context-registry";

import styles from "./context-memory.module.css";

type Section = Readonly<{
  status: "idle" | "loading" | "ready" | "failed" | "stale";
  page?: RegistryPage;
}>;
type Sections = Partial<Record<RegistryCollection, Section>>;

export function ContextRegistry({
  principalId,
  onSharedInvalidated,
}: Readonly<{
  principalId: string;
  onSharedInvalidated: () => void;
}>) {
  const [sections, setSections] = useState<Sections>({});
  const [sessionEnded, setSessionEnded] = useState(false);
  const opened = useRef(new Set<RegistryCollection>());
  const requests = useRef(new Map<RegistryCollection, AbortController>());
  const timers = useRef(
    new Map<RegistryCollection, ReturnType<typeof setTimeout>>(),
  );
  const sessionBlocked = useRef(false);
  const sharedGeneration = useRef(0);

  const clear = useCallback((collection: RegistryCollection) => {
    requests.current.get(collection)?.abort();
    requests.current.delete(collection);
    clearTimeout(timers.current.get(collection));
    timers.current.delete(collection);
  }, []);

  const invalidateShared = useCallback(() => {
    sharedGeneration.current += 1;
    for (const collection of registryCollections.filter(
      (key) => registryCollectionCopy[key].shared,
    ))
      clear(collection);
    setSections((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([key, value]) => [
          key,
          registryCollectionCopy[key as RegistryCollection].shared
            ? { status: "stale" }
            : value,
        ]),
      ),
    );
    onSharedInvalidated();
  }, [clear, onSharedInvalidated]);

  const load = useCallback(
    async (collection: RegistryCollection, cursor: string | null = null) => {
      if (sessionBlocked.current) return;
      clear(collection);
      const controller = new AbortController();
      const startedAt = performance.now();
      requests.current.set(collection, controller);
      const shared = registryCollectionCopy[collection].shared;
      const generation = sharedGeneration.current;
      setSections((previous) => ({
        ...previous,
        [collection]: { status: "loading" },
      }));
      try {
        const query = new URLSearchParams({ collection });
        if (cursor) query.set("cursor", cursor);
        const response = await fetch(`/api/memory/registry?${query}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
          headers: { "X-Emorapy-Expected-Principal": principalId },
        });
        if (
          controller.signal.aborted ||
          requests.current.get(collection) !== controller ||
          (shared && generation !== sharedGeneration.current)
        )
          return;
        if (response.status === 401) {
          sessionBlocked.current = true;
          for (const key of registryCollections) clear(key);
          setSections({});
          setSessionEnded(true);
          onSharedInvalidated();
          invalidateAuthenticatedPage();
          return;
        }
        if (!response.ok) {
          if (shared) invalidateShared();
          setSections((previous) => ({
            ...previous,
            [collection]: {
              status: response.status === 409 ? "stale" : "failed",
            },
          }));
          return;
        }
        const body = (await response.json()) as { data: RegistryPage };
        if (
          controller.signal.aborted ||
          requests.current.get(collection) !== controller ||
          (shared && generation !== sharedGeneration.current)
        )
          return;
        if (body.data.collection !== collection)
          throw new Error("Unexpected registry class.");
        if (body.data.state === "unavailable" && shared) invalidateShared();
        setSections((previous) => ({
          ...previous,
          [collection]: { status: "ready", page: body.data },
        }));
        // This deadline is measured from request start, never renewed by client
        // interaction or by a browser clock claiming an old permission is fresh.
        const remaining = Math.max(
          0,
          body.data.freshForMs - (performance.now() - startedAt),
        );
        timers.current.set(
          collection,
          setTimeout(() => {
            if (shared) invalidateShared();
            else
              setSections((previous) => ({
                ...previous,
                [collection]: { status: "stale" },
              }));
          }, remaining),
        );
      } catch {
        if (
          controller.signal.aborted ||
          requests.current.get(collection) !== controller
        )
          return;
        if (shared) invalidateShared();
        setSections((previous) => ({
          ...previous,
          [collection]: { status: "failed" },
        }));
      }
    },
    [clear, invalidateShared, onSharedInvalidated, principalId],
  );

  useEffect(() => {
    const revisit = () => {
      if (document.visibilityState === "visible") {
        onSharedInvalidated();
        for (const key of opened.current) void load(key);
      }
    };
    const hide = () => {
      for (const key of registryCollections) clear(key);
      setSections({});
      onSharedInvalidated();
    };
    const visibility = () =>
      document.visibilityState === "hidden" ? hide() : revisit();
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted) revisit();
    };
    window.addEventListener("focus", revisit);
    window.addEventListener("pageshow", pageshow);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("focus", revisit);
      window.removeEventListener("pageshow", pageshow);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
      for (const key of registryCollections) clear(key);
    };
  }, [clear, load, onSharedInvalidated]);

  return (
    <section className={styles.registry} aria-label="Context records">
      {sessionEnded ? (
        <p role="status">
          Your account could not be verified.{" "}
          <a href="/memory">Open AI Memory again</a>.
        </p>
      ) : (
        <>
          {[false, true].map((shared) => (
            <section
              key={String(shared)}
              aria-labelledby={
                shared ? "shared-records-title" : "private-records-title"
              }
            >
              <h2
                id={shared ? "shared-records-title" : "private-records-title"}
              >
                {shared ? "Shared records" : "Private records"}
              </h2>
              {registryCollections
                .filter((key) => registryCollectionCopy[key].shared === shared)
                .map((collection) => {
                  const copy = registryCollectionCopy[collection];
                  const section = sections[collection] ?? { status: "idle" };
                  const page = section.page;
                  return (
                    <details
                      className={styles.registryDisclosure}
                      key={collection}
                      onToggle={(event) => {
                        if (event.currentTarget.open) {
                          opened.current.add(collection);
                          void load(collection);
                        } else {
                          opened.current.delete(collection);
                          clear(collection);
                          setSections((previous) => ({
                            ...previous,
                            [collection]: { status: "idle" },
                          }));
                        }
                      }}
                    >
                      <summary>{copy.title}</summary>
                      <div className={styles.registryContent}>
                        <p>{copy.boundary}</p>
                        <div
                          aria-live="polite"
                          aria-busy={section.status === "loading"}
                        >
                          {section.status === "loading" && (
                            <p>Loading this list…</p>
                          )}
                          {(section.status === "failed" ||
                            section.status === "stale") && (
                            <p>
                              {section.status === "stale"
                                ? "This list may be out of date. Refresh it to review the latest records."
                                : "This list could not load, so it cannot show whether anything is here. Refresh to try again."}
                            </p>
                          )}
                          {page?.state === "unavailable" && (
                            <p>
                              Shared records cannot be shown while your
                              connection cannot be checked. Review your
                              relationship, then try again.
                            </p>
                          )}
                          {page?.state === "verified" && (
                            <>
                              {page.records.length === 0 ? (
                                <p>Nothing here yet.</p>
                              ) : (
                                <ul className={styles.registryList}>
                                  {page.records.map((record) => (
                                    <li key={record.id}>
                                      <div
                                        className={styles.registryRowHeading}
                                      >
                                        <h3>{record.title}</h3>
                                        <span>
                                          {record.status.replaceAll("_", " ")}
                                        </span>
                                      </div>
                                      <p className={styles.registryReference}>
                                        {record.sourceReference}
                                      </p>
                                      <dl>
                                        <div>
                                          <dt>Audience</dt>
                                          <dd>{record.audience}</dd>
                                        </div>
                                        <div>
                                          <dt>Purpose and scope</dt>
                                          <dd>
                                            {record.purpose} · {record.scope}
                                          </dd>
                                        </div>
                                        <div>
                                          <dt>Duration</dt>
                                          <dd>{record.duration}</dd>
                                        </div>
                                        {record.reviewAt && (
                                          <div>
                                            <dt>Review</dt>
                                            <dd>
                                              <time dateTime={record.reviewAt}>
                                                {new Date(
                                                  record.reviewAt,
                                                ).toLocaleString("en-GB", {
                                                  timeZone: "UTC",
                                                })}{" "}
                                                UTC
                                              </time>
                                            </dd>
                                          </div>
                                        )}
                                        {record.expiresAt && (
                                          <div>
                                            <dt>Expiry</dt>
                                            <dd>
                                              <time dateTime={record.expiresAt}>
                                                {new Date(
                                                  record.expiresAt,
                                                ).toLocaleString("en-GB", {
                                                  timeZone: "UTC",
                                                })}{" "}
                                                UTC
                                              </time>
                                            </dd>
                                          </div>
                                        )}
                                      </dl>
                                      <p>{record.futureEffect}</p>
                                      {record.detailHref ? (
                                        <a
                                          className={styles.registryAction}
                                          href={record.detailHref}
                                        >
                                          Review at source{" "}
                                          <span aria-hidden="true">→</span>
                                        </a>
                                      ) : (
                                        <p>
                                          Source review is currently
                                          unavailable.
                                        </p>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </>
                          )}
                        </div>
                        <div className={styles.registryControls}>
                          <button
                            className={styles.registryAction}
                            type="button"
                            disabled={section.status === "loading"}
                            onClick={() => void load(collection)}
                          >
                            Refresh this list
                          </button>
                          {collection !== "preferences" && page?.nextCursor && (
                            <button
                              className={styles.registryAction}
                              type="button"
                              disabled={section.status === "loading"}
                              onClick={() =>
                                void load(collection, page.nextCursor!)
                              }
                            >
                              Next records <span aria-hidden="true">→</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </details>
                  );
                })}
            </section>
          ))}
        </>
      )}
    </section>
  );
}
