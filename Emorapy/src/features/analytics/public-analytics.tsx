"use client";

import type { ReactNode } from "react";

type PublicAnalyticsProps = Readonly<{
  children: ReactNode;
}>;

export function PublicAnalytics({ children }: PublicAnalyticsProps) {
  return children;
}
