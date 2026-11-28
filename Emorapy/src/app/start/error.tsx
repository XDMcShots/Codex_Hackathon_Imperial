"use client";

import { MentalSupportAccountShell } from "@/features/mental-support/identity";
import styles from "@/features/mental-support/mental-support.module.css";

type Props = Readonly<{
  reset: () => void;
}>;

export default function ProductEntryError({ reset }: Props) {
  return (
    <MentalSupportAccountShell>
      <h1 role="alert">Couldn’t load sign-in</h1>
      <button className={styles.primary} onClick={reset} type="button">
        Try again
      </button>
    </MentalSupportAccountShell>
  );
}
