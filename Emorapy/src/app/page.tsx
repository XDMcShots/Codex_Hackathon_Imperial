import type { Metadata } from "next";
import { headers } from "next/headers";

import { productMission, productName } from "@/features/mental-support/brand";
import { MentalSupportHomepage } from "@/features/mental-support/homepage";
import {
  canUseHomepageMia,
  homepageMiaOrigin,
} from "@/features/mental-support/homepage-mia-access";

export const metadata: Metadata = {
  title: productName,
  description: productMission,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: productName,
    title: productName,
    description: productMission,
  },
  twitter: {
    card: "summary",
    title: productName,
    description: productMission,
  },
};

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ mia?: string | string[] }>;
}) {
  const localMiaCall =
    homepageMiaOrigin() !== null &&
    (await searchParams).mia === "1" &&
    canUseHomepageMia(await headers());
  return <MentalSupportHomepage localMiaCall={localMiaCall} />;
}
