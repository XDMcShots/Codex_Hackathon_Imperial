"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState } from "react";

import styles from "./public-story.module.css";

export function PublicStoryHeader({ page }: { page: "about" | "story" }) {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const links: { href: Route; label: string }[] =
    page === "about"
      ? [
          { href: "#origin", label: "Our beginning" },
          { href: "#building", label: "What we build" },
          { href: "#future", label: "Our ambition" },
        ]
      : [
          { href: "/about#why", label: "Our story" },
          { href: "#the-bridge", label: "The bridge" },
          { href: "#sources", label: "Sources" },
        ];

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 761px)");
    const onResize = () => {
      if (wide.matches) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open) {
        setOpen(false);
        menuButton.current?.focus();
      }
    };
    wide.addEventListener("change", onResize);
    document.addEventListener("keydown", onKey);
    return () => {
      wide.removeEventListener("change", onResize);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <header className={styles["site-header"]}>
      <Link className={styles.wordmark} href="/" aria-label="EMORAPY home">
        EMORAPY
        <span className={styles["wordmark-dot"]} aria-hidden="true">
          .
        </span>
      </Link>
      <nav className={styles["desktop-nav"]} aria-label="Main navigation">
        {links.map((link) => (
          <Link key={link.href} href={link.href}>
            {link.label}
          </Link>
        ))}
      </nav>
      <Link
        className={styles["header-cta"]}
        href={page === "about" ? "/start" : "/about#why"}
      >
        {page === "about" ? "Explore EMORAPY" : "Back to About Us"}
        <span aria-hidden="true">↗</span>
      </Link>
      <button
        ref={menuButton}
        className={styles["menu-button"]}
        type="button"
        aria-expanded={open}
        aria-controls="public-story-mobile-nav"
        aria-label={open ? "Close navigation" : "Open navigation"}
        onClick={() => setOpen((value) => !value)}
      >
        <span />
        <span />
      </button>
      <nav
        className={styles["mobile-nav"]}
        id="public-story-mobile-nav"
        aria-label="Mobile navigation"
        hidden={!open}
      >
        {links.map((link) => (
          <Link key={link.href} href={link.href} onClick={() => setOpen(false)}>
            {link.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
