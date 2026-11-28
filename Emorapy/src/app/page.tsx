import type { Metadata } from "next";
import { headers } from "next/headers";

import { MentalSupportHomepage } from "@/features/mental-support/homepage";
import {
  canUseHomepageMia,
  homepageMiaOrigin,
} from "@/features/mental-support/homepage-mia-access";
import {
  mentalSupportMission,
  mentalSupportName,
} from "@/features/mental-support/identity";

export const metadata: Metadata = {
  title: mentalSupportName,
  description: mentalSupportMission,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: mentalSupportName,
    title: mentalSupportName,
    description: mentalSupportMission,
  },
  twitter: {
    card: "summary",
    title: mentalSupportName,
    description: mentalSupportMission,
  },
};

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ mia?: string | string[] }>;
}) {
  const showMia =
    homepageMiaOrigin() !== null &&
    (await searchParams).mia === "1" &&
    canUseHomepageMia(await headers());
  return <MentalSupportHomepage showMia={showMia} />;
}
