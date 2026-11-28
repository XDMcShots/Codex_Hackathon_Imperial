"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./public-story.module.css";

const chapters = [
  { id: "one-person", label: "A whole life" },
  { id: "getting-there", label: "The first step" },
  { id: "opening-up", label: "Opening up to AI" },
  { id: "two-people", label: "Two histories" },
  { id: "the-bridge", label: "The bridge" },
  { id: "professional-time", label: "Human time" },
  { id: "sources", label: "Sources & scope" },
] as const;

export function StoryReadingGuide() {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [reading, setReading] = useState({ progress: 0, active: "" });

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 980px)");
    const syncDisclosure = () => {
      if (disclosure.current) disclosure.current.open = !narrow.matches;
    };
    syncDisclosure();
    narrow.addEventListener("change", syncDisclosure);
    let frame = 0;
    const update = () => {
      const main = document.getElementById("main-content");
      if (!main) return;
      const box = main.getBoundingClientRect();
      const top = box.top + window.scrollY;
      const distance = Math.max(1, box.height - window.innerHeight);
      const progress = Math.round(
        Math.max(0, Math.min(100, ((window.scrollY - top) / distance) * 100)),
      );
      let active = "";
      for (const chapter of chapters) {
        if (
          (document.getElementById(chapter.id)?.getBoundingClientRect().top ??
            Infinity) <= 150
        )
          active = chapter.id;
      }
      setReading((previous) =>
        previous.progress === progress && previous.active === active
          ? previous
          : { progress, active },
      );
      frame = 0;
    };
    const requestUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    window.addEventListener("scroll", requestUpdate, { passive: true });
    window.addEventListener("resize", requestUpdate);
    window.addEventListener("load", requestUpdate);
    requestUpdate();
    return () => {
      window.cancelAnimationFrame(frame);
      narrow.removeEventListener("change", syncDisclosure);
      window.removeEventListener("scroll", requestUpdate);
      window.removeEventListener("resize", requestUpdate);
      window.removeEventListener("load", requestUpdate);
    };
  }, []);

  const active = chapters.find((chapter) => chapter.id === reading.active);
  return (
    <aside className={styles["article-sidebar"]}>
      <details ref={disclosure} className={styles["reader-navigation"]}>
        <summary>
          In this story <span aria-hidden="true">+</span>
        </summary>
        <nav aria-label="In this story">
          <ol>
            {chapters.map((chapter, index) => (
              <li key={chapter.id}>
                <a
                  href={"#" + chapter.id}
                  aria-current={
                    reading.active === chapter.id ? "location" : undefined
                  }
                  onClick={() => {
                    if (
                      window.matchMedia("(max-width: 980px)").matches &&
                      disclosure.current
                    )
                      disclosure.current.open = false;
                  }}
                >
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  {chapter.label}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </details>
      <div className={styles["reading-progress"]}>
        <progress
          max={100}
          value={reading.progress}
          aria-label="Article reading progress"
        />
        <span>{active ? active.label : "Beginning the story"}</span>
      </div>
      <a className={styles["sidebar-return"]} href="/about#why">
        ← About EMORAPY
      </a>
    </aside>
  );
}
