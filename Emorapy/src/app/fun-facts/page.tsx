import type { Metadata } from "next";

import { FactCollection } from "@/features/fun-facts/fact-collection";
import { ResourcePage } from "@/features/support-around-you/resource-page";

export const metadata: Metadata = { title: "Fun facts" };

export default function FunFactsPage() {
  return (
    <ResourcePage
      title="Fun facts"
      description="A few things you might not know about everyday wellbeing."
    >
      <FactCollection />
    </ResourcePage>
  );
}
