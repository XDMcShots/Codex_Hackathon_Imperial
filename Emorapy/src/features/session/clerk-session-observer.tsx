"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";

import { invalidateAuthenticatedPage } from "./invalidate-authenticated-page";

export function ClerkSessionObserver() {
  const { isLoaded, userId } = useAuth({ treatPendingAsSignedOut: false });
  const previousUserId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!isLoaded) return;
    const previous = previousUserId.current;
    previousUserId.current = userId;
    if (previous != null && previous !== userId) invalidateAuthenticatedPage();
  }, [isLoaded, userId]);

  return null;
}
