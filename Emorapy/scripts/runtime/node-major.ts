export const requiredProductNodeMajor = 24;

export class UnsupportedNodeMajorError extends Error {
  constructor(
    readonly actualMajor: number | null,
    readonly requiredMajor: number,
  ) {
    super(`Node.js major ${requiredMajor} is required for Product verification.`);
    this.name = "UnsupportedNodeMajorError";
  }
}

export function parseNodeMajor(version: string): number | null {
  const match = /^v?(\d+)(?:\.|$)/u.exec(version.trim());
  if (!match) {
    return null;
  }

  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

export function assertProductNodeMajor(version: string): number {
  const actualMajor = parseNodeMajor(version);

  if (actualMajor !== requiredProductNodeMajor) {
    throw new UnsupportedNodeMajorError(
      actualMajor,
      requiredProductNodeMajor,
    );
  }

  return actualMajor;
}
