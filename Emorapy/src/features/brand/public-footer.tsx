import Link from "next/link";

import styles from "./public-pages.module.css";

export function PublicFooter() {
  return (
    <footer className={styles.footer}>
      <div>
        <Link className={styles.wordmark} href="/" aria-label="EMORAPY home">
          EMORAPY
        </Link>
        <p>EMORAPY is operated by ATM COMMERCE LTD.</p>
      </div>
      <nav aria-label="Legal and support">
        <Link href="/about">About Us</Link>
        <Link href="/terms">Terms of Use</Link>
        <Link href="/privacy">Privacy and support</Link>
        <Link href="/privacy#support">Support</Link>
      </nav>
      <p>
        Early access. AI can make mistakes. Not therapy, diagnosis, crisis
        response or professional support. Relevant content is processed by
        OpenAI.
      </p>
    </footer>
  );
}
