import type { Metadata } from "next";
import { AboutUs } from "@/features/brand/about/about-us";

export const metadata: Metadata = {
  title: "About EMORAPY — Our origin and ambition",
  description:
    "Why EMORAPY began, the support gap we see and the future we are working towards.",
  alternates: {
    canonical: "/about",
  },
  openGraph: {
    title: "About EMORAPY — Our origin and ambition",
    description:
      "Why EMORAPY began, the support gap we see and the future we are working towards.",
    url: "/about",
    type: "website",
    images: [
      {
        url: "/brand-assets/brand004/bridge-hero.png",
        alt: "About EMORAPY — Our origin and ambition",
      },
    ],
  },
};

export default function Page() {
  return <AboutUs />;
}
