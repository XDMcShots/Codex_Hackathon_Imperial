import type { Metadata } from "next";
import { BridgeStory } from "@/features/brand/about/bridge-story";

export const metadata: Metadata = {
  title: "Why support should carry your story forward — EMORAPY",
  description:
    "The research behind our ambition to connect private reflection with human support, with context reviewed and shared by choice.",
  alternates: {
    canonical: "/stories/the-bridge",
  },
  openGraph: {
    title: "Why support should carry your story forward — EMORAPY",
    description:
      "The research behind our ambition to connect private reflection with human support, with context reviewed and shared by choice.",
    url: "/stories/the-bridge",
    type: "article",
    images: [
      {
        url: "/brand-assets/brand004/story-reflection-v3.png",
        alt: "Why support should carry your story forward — EMORAPY",
      },
    ],
  },
};

export default function Page() {
  return <BridgeStory />;
}
