"use client";

import { useCallback, useEffect, useRef } from "react";

/** Capture the originating mount, including across React effect reconnects. */
export function useOutcomeRequestScope(actorUserId: string, caseId: string) {
  const scopeRef = useRef({ active: true });
  useEffect(() => {
    const scope = scopeRef.current;
    scope.active = true;
    return () => {
      scope.active = false;
      if (scopeRef.current === scope) scopeRef.current = { active: false };
    };
  }, [actorUserId, caseId]);
  return useCallback(() => {
    const scope = scopeRef.current;
    return () => scope.active;
  }, []);
}
