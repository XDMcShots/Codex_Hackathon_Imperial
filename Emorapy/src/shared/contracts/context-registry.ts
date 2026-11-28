export const registryCollections = [
  "preferences",
  "private_memories",
  "private_proposals",
  "capsules",
  "shared_proposals",
  "shared_memories",
  "long_history",
] as const;

export type RegistryCollection = (typeof registryCollections)[number];

export const registryCollectionCopy: Record<
  RegistryCollection,
  Readonly<{ title: string; boundary: string; shared: boolean }>
> = {
  preferences: {
    title: "Support preferences",
    boundary:
      "How you asked your companion to respond. Change them in How I want support.",
    shared: false,
  },
  private_memories: {
    title: "Confirmed private memories",
    boundary:
      "Things you confirmed for your companion to remember, including ones you later stopped. Being active does not mean a memory is used in every reply.",
    shared: false,
  },
  private_proposals: {
    title: "Private learning proposals",
    boundary:
      "Suggestions your companion made for you to review. A suggestion is not a memory until you confirm it.",
    shared: false,
  },
  capsules: {
    title: "Your reviewable Context Capsules",
    boundary:
      "Exact words you prepared to share in a Room. Your partner's private drafts never appear here.",
    shared: true,
  },
  shared_proposals: {
    title: "Shared memory proposals",
    boundary:
      "Suggested shared wording you can review in this relationship. Private drafts and undecided choices are not shown.",
    shared: true,
  },
  shared_memories: {
    title: "Shared relationship memory",
    boundary:
      "Wording both of you can see. A perspective or disagreement is never treated as an agreed fact.",
    shared: true,
  },
  long_history: {
    title: "Shared long-history permissions",
    boundary:
      "Whether each active Room may use its earlier messages. This shows the latest permission, not when it was used.",
    shared: true,
  },
};

export type RegistryRecord = Readonly<{
  id: string;
  // Public shared-proposal revisions may include source-private edits.
  // Other registry collections retain their domain version; this shared type
  // does not enforce that distinction without collection-level validation.
  version?: number;
  title: string;
  status: string;
  sourceReference: string;
  audience: string;
  purpose: string;
  scope: string;
  duration: string;
  futureEffect: string;
  reviewAt: string | null;
  expiresAt: string | null;
  detailHref: string | null;
}>;

export type RegistryPage = Readonly<{
  collection: RegistryCollection;
  state: "verified" | "unavailable";
  records: readonly RegistryRecord[];
  nextCursor: string | null;
  verifiedAt: string;
  freshForMs: number;
}>;
