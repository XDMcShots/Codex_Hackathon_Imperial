"use client";

import Link from "next/link";

import { carryPrivateDraft } from "@/features/private-conversation/carried-draft";

// UX-010F: carries the draft only for a plain click that opens Private in
// this tab; a new-tab click must not leave the draft behind here.
export function HeroPrivateFirst({
  className,
  draft,
  principalId,
}: Readonly<{
  className?: string | undefined;
  draft: string;
  principalId: string;
}>) {
  return (
    <Link
      className={className}
      href="/private#new-conversation"
      prefetch={false}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        carryPrivateDraft(draft, principalId);
      }}
    >
      Talk it through privately first
    </Link>
  );
}
