import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Newsreader, Source_Sans_3 } from "next/font/google";

import { clerkAppearance } from "@/features/session/clerk-appearance";
import { ClerkSessionObserver } from "@/features/session/clerk-session-observer";
import { getAuthEnvironment } from "@/server/config/auth-environment";
import { RuntimeAnalyticsProvider } from "@/features/analytics/runtime-analytics";
import {
  mentalSupportMission,
  mentalSupportName,
} from "@/features/mental-support/identity";

import "./globals.css";

const newsreader = Newsreader({
  subsets: ["latin"],
  variable: "--font-newsreader",
});

const sourceSans = Source_Sans_3({
  subsets: ["latin"],
  variable: "--font-source-sans",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_BASE_URL ?? "http://127.0.0.1:3000"),
  title: mentalSupportName,
  description: mentalSupportMission,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const authEnvironment = getAuthEnvironment();
  const content = (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      {children}
    </>
  );

  return (
    <html lang="en" className={`${newsreader.variable} ${sourceSans.variable}`}>
      <body>
        <RuntimeAnalyticsProvider>
          {authEnvironment.provider === "clerk" ? (
            <ClerkProvider
              publishableKey={authEnvironment.publishableKey}
              appearance={clerkAppearance}
            >
              <ClerkSessionObserver />
              {content}
            </ClerkProvider>
          ) : (
            content
          )}
        </RuntimeAnalyticsProvider>
      </body>
    </html>
  );
}
