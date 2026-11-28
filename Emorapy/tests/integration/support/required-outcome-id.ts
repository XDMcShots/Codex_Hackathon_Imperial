// Integration fixtures must use the Outcome actually created for this actor.
export function requiredOutcomeId(id: string | null | undefined): string {
  if (!id) throw new Error("Expected a fixture Outcome ID");
  return id;
}
