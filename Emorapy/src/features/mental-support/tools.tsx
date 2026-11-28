import Link from "next/link";

import styles from "./mental-support.module.css";
import { mentalSupportTools } from "./tool-links";

export function MentalSupportTools() {
  return (
    <nav className={styles.tools} aria-label="Support tools">
      <h2>Tools</h2>
      <ul>
        {mentalSupportTools.map(({ href, label, Icon }) => (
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
