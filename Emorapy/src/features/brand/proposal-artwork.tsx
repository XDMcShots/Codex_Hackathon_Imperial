import type { CSSProperties } from "react";

import styles from "./public-pages.module.css";

type Props = Readonly<{
  page: "brand" | "product";
  rect: readonly [number, number, number, number];
  className?: string | undefined;
  clip?: string;
  mask?: string;
}>;

/** Decorative crops from unchanged owner-selected raster assets; never page text. */
export function ProposalArtwork({
  page,
  rect,
  className = "",
  clip,
  mask,
}: Props) {
  const [x, y, width, height] = rect;
  const [sourceWidth, sourceHeight] =
    page === "brand" ? [940, 1672] : [796, 1976];
  const file =
    page === "brand" ? "01-brand-home.png" : "02-emorapy-product.png";
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={`${styles.artwork} ${className}`}
      viewBox={`${x} ${y} ${width} ${height}`}
      preserveAspectRatio="xMidYMid slice"
      style={
        {
          aspectRatio: `${width} / ${height}`,
          clipPath: clip,
          maskImage: mask,
        } as CSSProperties
      }
    >
      <image
        href={`/brand-assets/brand003/${file}`}
        width={sourceWidth}
        height={sourceHeight}
      />
    </svg>
  );
}
