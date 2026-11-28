import Link from "next/link";

import styles from "./room.module.css";

export function EndedRoomUnavailable() {
  return (
    <section className={styles.accessEnded} aria-labelledby="room-unavailable">
      <h1 id="room-unavailable">This Room is unavailable.</h1>
      <Link href="/chats" prefetch={false}>
        Return to chats
      </Link>
    </section>
  );
}
