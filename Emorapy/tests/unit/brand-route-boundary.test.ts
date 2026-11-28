import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const assetManifest = {
  "ally-product-watercolor.webp": {
    bytes: 37_768,
    sha256: "b49532ff6e2b6881b11ded751ceb0776c23fc2b82fe87551e6607f8917204e71",
  },
  "barriers-watercolor.webp": {
    bytes: 40_780,
    sha256: "105fe0855f6c2379d60787e6cf69156bb5dd25690013f475dd4aa9ed8492f670",
  },
  "context-memory-boundary-watercolor-v2.webp": {
    bytes: 114_332,
    sha256: "16b106471eb93d2a9b2fe0a2fa213a0baed03fdffc4a22bdf2a942f64bbaf70e",
  },
  "emorapy-product-watercolor.webp": {
    bytes: 44_586,
    sha256: "a16d60338e88ab1d1452e92225f88ba11c1dd636c032130802957990998c2252",
  },
  "entry-boundaries-watercolor.webp": {
    bytes: 55_316,
    sha256: "b2dbffc4900cd667cd6cc95275794c6cdcba77f5c0a20b3e434a47cb484c98fa",
  },
  "hero-watercolor-mobile.webp": {
    bytes: 52_732,
    sha256: "9716b1a2c2b53eb7d75caa74d5d6998b40b0aa872ec0f6f3a3fc340387b56650",
  },
  "hero-watercolor.webp": {
    bytes: 61_906,
    sha256: "4bd12e24f026fe056dc7b14a77cc4c0699bf6b3dbd4371ec619562d9a691bb01",
  },
  "journey-watercolor.webp": {
    bytes: 67_628,
    sha256: "0b64b382b9dd5e6f9d850198848ef8abc7a8a920f2cd77c281def455ab6e6e9c",
  },
  "mission-bridge-watercolor.webp": {
    bytes: 29_966,
    sha256: "4d9f41653d85f9abdc093e5448f84003c1717ba1daec49f68e1b9c34f06a6c66",
  },
  "proof-private.webp": {
    bytes: 18_444,
    sha256: "c2f0e4d2d9e8c69807a3e3d3afa2cb841b5326ec48d1d9f1b5e3f46c935cb4d5",
  },
  "proof-review.webp": {
    bytes: 45_540,
    sha256: "45bc01e79969aa460fedf4be0eaa73d90b4b9f91e76ca67a663556ccf20aa443",
  },
  "trust-watercolor.webp": {
    bytes: 34_876,
    sha256: "96b17bea87ca8f97fc1b4efcbd5d3ed9daa55c831efcce4e6515873dee388d7d",
  },
} as const;

describe("public Brand Homepage runtime boundary", () => {
  it("keeps the public Brand Homepage auth-free while mounting one environment-aware provider for product routes", () => {
    const publicSources = [
      "src/app/page.tsx",
      "src/features/brand/brand-homepage.tsx",
      "src/features/brand/brand-details.tsx",
      "src/features/brand/public-footer.tsx",
      "src/features/brand/proposal-artwork.tsx",
    ].map(source);

    for (const publicSource of publicSources) {
      expect(publicSource).not.toContain("@clerk/nextjs");
      expect(publicSource).not.toContain("getAuthEnvironment");
      expect(publicSource).not.toContain("resolveCurrentPrincipal");
      expect(publicSource).not.toContain("sessionCookieName");
    }

    const layout = source("src/app/layout.tsx");
    expect(layout).toContain("@clerk/nextjs");
    expect(layout).toContain("getAuthEnvironment");
    expect(layout).toContain('authEnvironment.provider === "clerk"');
    expect(layout).toContain("<ClerkProvider");
    expect(layout).toContain("publishableKey={authEnvironment.publishableKey}");
    expect(layout).toContain("appearance={clerkAppearance}");
    expect(layout).toContain("{children}");
    expect(source("src/app/private/page.tsx")).not.toContain("ClerkProvider");
  });

  it("keeps nested Clerk control boundaries compatible with the root provider", () => {
    expect(source("src/features/session/clerk-entry-actions.tsx")).toContain(
      "ClerkProvider",
    );
    expect(source("src/features/session/clerk-logout-button.tsx")).toContain(
      "ClerkProvider",
    );
  });

  it("freezes the reviewed runtime asset family and transfer budgets", () => {
    const assetDirectory = resolve(process.cwd(), "public/brand-assets");
    expect(
      readdirSync(assetDirectory)
        .filter((name) => statSync(resolve(assetDirectory, name)).isFile())
        .sort(),
    ).toEqual(Object.keys(assetManifest).sort());

    let totalBytes = 0;
    for (const [name, expected] of Object.entries(assetManifest)) {
      const path = resolve(assetDirectory, name);
      const bytes = statSync(path).size;
      const sha256 = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex");

      expect(bytes, name).toBe(expected.bytes);
      expect(sha256, name).toBe(expected.sha256);
      expect(bytes, name).toBeLessThanOrEqual(
        name === "hero-watercolor.webp"
          ? 300_000
          : name === "hero-watercolor-mobile.webp"
            ? 200_000
            : 180_000,
      );
      totalBytes += bytes;
    }

    expect(totalBytes).toBeLessThanOrEqual(1_800_000);
  });
  it("preserves the selected proposal bytes independently of the historical asset budgets", () => {
    const directory = resolve(process.cwd(), "public/brand-assets/brand003");
    const manifest = JSON.parse(
      readFileSync(resolve(directory, "manifest.json"), "utf8"),
    ) as {
      assets: Array<{ file: string; bytes: number; sha256: string }>;
    };
    expect(manifest.assets.map(({ file }) => file)).toEqual([
      "01-brand-home.png",
      "02-emorapy-product.png",
    ]);
    for (const asset of manifest.assets) {
      const bytes = readFileSync(resolve(directory, asset.file));
      expect(bytes.length).toBe(asset.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        asset.sha256,
      );
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    }
  });
});
