import {
  BookOpen,
  ListChecks,
  MapPin,
  Sparkle,
} from "@phosphor-icons/react/ssr";
import Link from "next/link";

import styles from "./mental-support.module.css";

const tools = [
  { href: "/todo", label: "To-do", Icon: ListChecks },
  { href: "/personal-memory", label: "Personal Memory", Icon: BookOpen },
  { href: "/support-around-you", label: "Support Around You", Icon: MapPin },
  { href: "/fun-facts", label: "Fun Facts", Icon: Sparkle },
] as const;

export function MentalSupportTools() {
  return (
    <nav className={styles.tools} aria-label="Support tools">
      <h2>Tools</h2>
      <ul>
        {tools.map(({ href, label, Icon }) => (
          <li key={href}>
            <Link href={href} prefetch={false}>
              <Icon size={19} aria-hidden="true" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
