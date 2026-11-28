import type { Metadata } from "next";

import { BrandHomepage } from "@/features/brand/brand-homepage";

export const metadata: Metadata = {
  title: "EMORAPY — Care in the everyday",
  description:
    "Care in the everyday. Understanding in the difficult moments. Discover EMORAPY and Emorapy Ally.",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "EMORAPY",
    title: "EMORAPY — Care in the everyday",
    description:
      "Private reflection, selective sharing, and shared choices under visible rules.",
    images: [
      {
        url: "/brand-assets/hero-watercolor.webp",
        width: 1448,
        height: 1086,
        alt: "Two people approach a shared starting point with the EMORAPY guide between them.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "EMORAPY — Care in the everyday",
    description:
      "Private reflection, selective sharing, and shared choices under visible rules.",
    images: ["/brand-assets/hero-watercolor.webp"],
  },
};

export default function BrandPage() {
  return <BrandHomepage />;
}
