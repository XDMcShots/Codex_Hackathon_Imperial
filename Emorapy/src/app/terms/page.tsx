import Link from "next/link";

import styles from "../privacy/privacy.module.css";

export const metadata = { title: "Terms of Use | EMORAPY" };

export default function TermsPage() {
  return (
    <main id="main-content" className={styles.notice}>
      <Link href="/">EMORAPY</Link>
      <h1>Terms of Use</h1>
      <p>Early access · Version 21 September 2026</p>
      <p>
        These terms apply to your use of EMORAPY, an AI relationship-support
        product for private reflection and communication. AI replies can be
        wrong. They do not establish another person&apos;s intentions or decide
        who is right. EMORAPY is not therapy, diagnosis, professional advice or
        an emergency service.
      </p>

      <h2>Using EMORAPY</h2>
      <p>
        You must meet the legal requirements that apply to your use of EMORAPY.
        If you are a minor, you must have your parent or legal guardian&apos;s
        permission to use the service. By accepting these terms, you confirm
        that you meet these requirements.
      </p>

      <h2>Your account and conduct</h2>
      <p>
        Use your own account and keep your sign-in details secure. Do not use
        EMORAPY to threaten, harass or coerce someone, access another
        person&apos;s account or private content, or bypass access controls.
        Respect another participant&apos;s choice to decline, pause or leave.
      </p>

      <h2>Privacy and sharing</h2>
      <p>
        Clerk handles authentication, EMORAPY stores saved information on
        Railway, and relevant content is sent to OpenAI to generate replies.
        Read our <Link href="/privacy">Privacy Notice</Link> for details about
        data handling and your choices.
      </p>
      <p>
        Private conversations are not automatically shared with another
        participant. Accepting these terms does not connect you to another
        account, approve individual sharing decisions or replace the AI
        permissions you choose within the product.
      </p>

      <h2>Early access</h2>
      <p>
        Features may change or be unavailable. We do not guarantee that using
        EMORAPY will resolve a conflict or improve a relationship. You decide
        whether to act on a suggestion and what to share.
      </p>

      <h2>Data requests and contact</h2>
      <p>
        Signing out or withdrawing from a case does not automatically erase
        saved records. For support, privacy questions or data requests, use the
        contact details in our{" "}
        <Link href="/privacy#support">Privacy Notice</Link>. Requests are
        handled manually, and the contact channel is not an emergency or
        continuously monitored service.
      </p>
      <Link href="/start">Back to EMORAPY</Link>
    </main>
  );
}
