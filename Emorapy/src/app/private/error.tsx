"use client";

import { MentalSupportAccountShell } from "@/features/mental-support/identity";
import styles from "@/features/mental-support/mental-support.module.css";

export default function PrivateConversationError() {
  return (
    <MentalSupportAccountShell>
      <h1 role="alert">Couldn’t load your Chat Room</h1>
      <p>Reload the page to try again.</p>
      <button
        type="button"
        className={styles.primary}
        onClick={() => window.location.reload()}
      >
        Reload Chat Room
      </button>
    </MentalSupportAccountShell>
  );
}
