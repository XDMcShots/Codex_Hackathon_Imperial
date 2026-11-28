"use client";

import { useEffect, useRef } from "react";

import { homeGreeting } from "@/features/home/home-layout";
import { focusAuthenticatedPage } from "@/features/session/focus-authenticated-page";
import { useViewerTimeZone } from "@/features/time/viewer-time";

const targetHash = "#welcome-title";

function viewerClock(timeZone: string) {
  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "numeric",
      hourCycle: "h23",
      timeZone,
    }).format(now),
  );
  return {
    date: new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone,
    }).format(now),
    greeting: homeGreeting(hour),
  };
}

// The server cannot know the viewer's clock, so it renders a neutral greeting
// and the browser fills in the viewer-local date and time of day.
export function HomeWelcomeHeading({
  displayName,
  dateClassName,
}: Readonly<{ displayName: string; dateClassName?: string | undefined }>) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const timeZone = useViewerTimeZone();
  const clock = timeZone ? viewerClock(timeZone) : null;

  useEffect(() => {
    if (window.location.hash !== targetHash) return;

    if (!headingRef.current) return;
    return focusAuthenticatedPage(headingRef.current);
  }, []);

  return (
    <>
      <p className={dateClassName} aria-hidden={clock ? undefined : true}>
        {clock?.date ?? " "}
      </p>
      <h1 id="welcome-title" ref={headingRef} tabIndex={-1}>
        {clock ? `${clock.greeting}, ${displayName}` : `Hello, ${displayName}.`}
      </h1>
    </>
  );
}
