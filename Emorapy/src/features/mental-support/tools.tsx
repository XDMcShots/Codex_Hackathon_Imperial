import Link from "next/link";

import { personalChatPrompts } from "@/shared/contracts/personal-chat-module";

import styles from "./mental-support.module.css";
import { mentalSupportTools } from "./tool-links";

const chatPrompts = {
  "/support-around-you": {
    label: "Draft a support request",
    text: personalChatPrompts.support,
  },
  "/fun-facts": {
    label: "Draft a fun fact request",
    text: personalChatPrompts.funFact,
  },
} as const;

export function MentalSupportTools({
  id,
  hidden,
  onDraftPrompt,
  draftPromptDisabled,
}: Readonly<{
  id: string;
  hidden: boolean;
  onDraftPrompt: ((text: string) => void) | undefined;
  draftPromptDisabled: boolean;
}>) {
  return (
    <nav
      id={id}
      className={styles.tools}
      aria-label="Support tools"
      hidden={hidden}
    >
      <h2>Tools</h2>
      <ul>
        {mentalSupportTools.map(({ href, label, Icon }) => {
          return (
            <li key={href}>
              {onDraftPrompt &&
              (href === "/support-around-you" || href === "/fun-facts") ? (
                <button
                  type="button"
                  disabled={draftPromptDisabled}
                  onClick={() => onDraftPrompt(chatPrompts[href].text)}
                >
                  <Icon size={19} aria-hidden="true" />
                  {chatPrompts[href].label}
                </button>
              ) : (
                <Link href={href} prefetch={false}>
                  <Icon size={19} aria-hidden="true" />
                  {label}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
