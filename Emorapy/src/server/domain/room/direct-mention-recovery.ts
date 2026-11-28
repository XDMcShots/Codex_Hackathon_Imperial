// Historical timeout rows do not establish whether a provider received a request.
export function isAmbiguousDirectMentionFailure(failureKind: string | null) {
  return failureKind === "delivery_unknown" || failureKind === "timeout";
}
