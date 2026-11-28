import type { Metadata } from "next";

import { ResourcePage } from "@/features/support-around-you/resource-page";
import { SupportDirectory } from "@/features/support-around-you/support-directory";

export const metadata: Metadata = { title: "Support around you" };

export default function SupportAroundYouPage() {
  return (
    <ResourcePage
      title="Support around you"
      description="Find people and services you can reach out to for mental health support in England."
    >
      <SupportDirectory />
    </ResourcePage>
  );
}
