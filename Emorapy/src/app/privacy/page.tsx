import Link from "next/link";

import { AnalyticsPrivacyDisclosure } from "@/features/analytics/analytics-privacy-disclosure";

import styles from "./privacy.module.css";

export const metadata = { title: "Privacy and support | EMORAPY" };

export default function PrivacyPage() {
  return (
    <main id="main-content" className={styles.notice}>
      <Link href="/">EMORAPY</Link>
      <h1>Privacy and support</h1>
      <p>Early access · Updated 6 November 2026</p>
      <p>EMORAPY is operated by ATM COMMERCE LTD.</p>
      <p>
        EMORAPY is an early-access AI relationship-support product. Features may
        change and AI replies can be wrong. It is not therapy, diagnosis,
        professional advice or an emergency service.
      </p>
      <h2>What happens to your information</h2>
      <p>
        Clerk handles account registration, authentication and session cookies.
        EMORAPY stores your account identifier, profile and the conversations,
        reflections and choices you save in its database hosted on Railway.
        Relevant conversation content and context are sent to OpenAI to generate
        AI replies. These services process information to provide the product;
        private does not mean that your content stays only on your device.
      </p>
      <p>
        Private conversations are not automatically shown to another
        participant. Connecting accounts does not itself share private content.
        Review each sharing choice before approving it. Do not submit passwords,
        payment details or information you are not comfortable sending to these
        services.
      </p>
      <p>
        When terms acceptance is required during signup, Clerk records the
        acceptance time with your account. This records an acceptance action; it
        does not verify your age or a parent or guardian&apos;s identity. See
        our <Link href="/terms">Terms of Use</Link> for the account terms.
      </p>
      <AnalyticsPrivacyDisclosure />
      <h2 id="data-requests">Your data and requests</h2>
      <p>
        Saved content remains in the service. Signing out or withdrawing a case
        does not automatically erase stored records. To ask about your data or
        request access, correction or deletion, contact us below. Requests are
        handled manually; this page does not promise immediate or automatic
        erasure.
      </p>
      <h2 id="support">Contact</h2>
      <p>
        For product support, privacy questions or data requests, email{" "}
        <a href="mailto:uk.alex.wong.uk@gmail.com">uk.alex.wong.uk@gmail.com</a>
        . Include only what is necessary to explain your request. Email is
        handled through Gmail; please do not send passwords or full private
        conversations.
      </p>
      <p>
        This inbox is not an emergency or continuously monitored service. If you
        are in immediate danger, contact your local emergency services or
        someone you trust who can help you get to safety.
      </p>
      <Link href="/start">Back to EMORAPY</Link>
    </main>
  );
}
