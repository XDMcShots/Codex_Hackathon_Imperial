import type { Metadata } from "next";

import { MentalSupportHomepage } from "@/features/mental-support/homepage";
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

export default function HomePage() {
  return <MentalSupportHomepage />;
}
