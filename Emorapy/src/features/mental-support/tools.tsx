import Link from "next/link";

import styles from "./mental-support.module.css";
import { mentalSupportTools } from "./tool-links";

const chatRequests = {
  "/support-around-you": "Show me human support options.",
  "/fun-facts": "Could you share a fun fact?",
} as const;

export function MentalSupportTools({
  onChatRequest,
  chatRequestDisabled,
}: Readonly<{
  onChatRequest: ((text: string) => void) | undefined;
  chatRequestDisabled: boolean;
}>) {
  return (
    <nav className={styles.tools} aria-label="Support tools">
      <h2>Tools</h2>
      <ul>
        {mentalSupportTools.map(({ href, label, Icon }) => {
          const content = (
            <>
              <Icon size={19} aria-hidden="true" />
              {label}
            </>
          );
          return (
            <li key={href}>
              {onChatRequest &&
              (href === "/support-around-you" || href === "/fun-facts") ? (
                <button
                  type="button"
                  disabled={chatRequestDisabled}
                  onClick={() => onChatRequest(chatRequests[href])}
                >
                  {content}
                </button>
              ) : (
                <Link href={href} prefetch={false}>
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
