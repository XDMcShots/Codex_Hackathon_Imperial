import { ArrowUpRight } from "@phosphor-icons/react/dist/ssr";
import { useId } from "react";

import {
  wellbeingFacts,
  type WellbeingFact,
} from "@/shared/support-resources/catalog";

import styles from "./fact-collection.module.css";

const [featured, ...otherFacts] = wellbeingFacts;

function FactSource({ source }: Readonly<{ source: WellbeingFact["source"] }>) {
  return (
    <a className={styles.source} href={source.href}>
      {source.name}
      <ArrowUpRight aria-hidden="true" size={16} weight="bold" />
    </a>
  );
}

export function FactCollection({
  compact = false,
}: Readonly<{ compact?: boolean }>) {
  const titleId = useId();
  return (
    <div className={compact ? styles.compactCollection : styles.collection}>
      <article className={styles.featured} aria-labelledby={titleId}>
        <h2 id={titleId}>{featured.title}</h2>
        <p>{featured.description}</p>
        <FactSource source={featured.source} />
      </article>

      {!compact ? (
        <ul className={styles.otherFacts} aria-label="More wellbeing facts">
          {otherFacts.map(({ id, title, description, source }) => (
            <li key={id}>
              <h2>{title}</h2>
              <p>{description}</p>
              <FactSource source={source} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
