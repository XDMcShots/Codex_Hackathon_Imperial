"use client";

import { Check, MapPin } from "@phosphor-icons/react";
import { type CSSProperties, useId, useState } from "react";

import { exampleCategories, supportExamples } from "./support-examples-data";
import styles from "./standalone-support.module.css";

type Filter = "All" | (typeof exampleCategories)[number];
type Location = "map" | "list";

const filters = ["All", ...exampleCategories] as const;
const categoryStyle = {
  "Peer groups": styles.peerGroups,
  Community: styles.community,
  "One-to-one": styles.oneToOne,
};
const numberedExamples = supportExamples.map((example, index) => ({
  ...example,
  number: index + 1,
}));

export function SupportExamples() {
  const id = useId();
  const mapId = `${id}-map`;
  const captionId = `${id}-caption`;
  const listId = `${id}-list`;
  const headingId = `${id}-heading`;
  const [filter, setFilter] = useState<Filter>("All");
  const [selection, setSelection] = useState<string | null>(null);
  const examples = numberedExamples.filter(
    ({ category }) => filter === "All" || category === filter,
  );
  const selected = examples.find((example) => example.id === selection);

  function changeFilter(next: Filter) {
    setFilter(next);
    if (next !== "All" && selected?.category !== next) setSelection(null);
  }

  function buttonId(location: Location, exampleId: string) {
    return `${id}-${location}-${exampleId}`;
  }

  function toggleSelection(exampleId: string, target: Location) {
    if (selection === exampleId) {
      setSelection(null);
      return;
    }

    setSelection(exampleId);
    const button = document.getElementById(buttonId(target, exampleId));
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }

  return (
    <section className={styles.examples} aria-labelledby={headingId}>
      <div className={styles.examplesHeader}>
        <h2 id={headingId}>Example resources</h2>
        <div
          className={styles.filters}
          role="group"
          aria-label="Filter example resources"
        >
          {filters.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              aria-controls={`${mapId} ${listId}`}
              onClick={() => changeFilter(option)}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      <p className="sr-only" role="status">
        {selected
          ? `Selected ${selected.title}.`
          : `${examples.length} examples shown.`}
      </p>

      <div className={styles.exampleLayout}>
        <section
          className={styles.mapPanel}
          aria-labelledby={`${id}-map-title`}
        >
          <div className={styles.mapHeader}>
            <MapPin aria-hidden="true" size={23} weight="duotone" />
            <div>
              <h3 id={`${id}-map-title`}>Demo map</h3>
              <p id={captionId}>Fictional examples and locations.</p>
            </div>
          </div>
          <div
            className={styles.map}
            id={mapId}
            role="group"
            aria-label="Demo map pins"
            aria-describedby={captionId}
          >
            <div className={styles.park} aria-hidden="true" />
            <div className={styles.streets} aria-hidden="true" />
            <div className={styles.water} aria-hidden="true" />
            <div className={styles.bridges} aria-hidden="true" />
            {examples.map(
              ({
                id: exampleId,
                number,
                title,
                position: [x, y],
                category,
              }) => (
                <button
                  key={exampleId}
                  id={buttonId("map", exampleId)}
                  className={`${styles.pin} ${categoryStyle[category]}`}
                  style={
                    { "--pin-x": `${x}%`, "--pin-y": `${y}%` } as CSSProperties
                  }
                  type="button"
                  aria-label={`Pin ${number}. ${title}`}
                  aria-pressed={selection === exampleId}
                  aria-controls={buttonId("list", exampleId)}
                  onClick={() => toggleSelection(exampleId, "list")}
                >
                  <span aria-hidden="true" className={styles.pinNumber}>
                    {number}
                  </span>
                  {selection === exampleId && (
                    <Check
                      className={styles.pinCheck}
                      aria-hidden="true"
                      size={13}
                      weight="bold"
                    />
                  )}
                </button>
              ),
            )}
          </div>
          <div className={styles.mapFooter}>
            {selected ? (
              <>
                <span>{selected.title}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelection(null);
                    document
                      .getElementById(buttonId("map", selected.id))
                      ?.focus();
                  }}
                >
                  Clear selection
                </button>
              </>
            ) : (
              <span>Choose a pin to see its example.</span>
            )}
          </div>
        </section>

        <ul id={listId} className={styles.exampleList}>
          {examples.map(
            ({ id: exampleId, number, title, description, category }) => (
              <li key={exampleId}>
                <button
                  id={buttonId("list", exampleId)}
                  className={`${styles.example} ${categoryStyle[category]}`}
                  type="button"
                  aria-label={`Example ${number}. ${title}`}
                  aria-describedby={`${id}-description-${exampleId}`}
                  aria-pressed={selection === exampleId}
                  aria-controls={buttonId("map", exampleId)}
                  onClick={() => toggleSelection(exampleId, "map")}
                >
                  <span aria-hidden="true" className={styles.listNumber}>
                    {number}
                  </span>
                  <span className={styles.exampleBody}>
                    <span className={styles.exampleCategory}>{category}</span>
                    <span className={styles.exampleTitle}>{title}</span>
                    <span
                      className={styles.exampleDescription}
                      id={`${id}-description-${exampleId}`}
                    >
                      {description}
                    </span>
                  </span>
                  {selection === exampleId ? (
                    <Check aria-hidden="true" size={20} weight="bold" />
                  ) : (
                    <MapPin aria-hidden="true" size={20} />
                  )}
                </button>
              </li>
            ),
          )}
        </ul>
      </div>
    </section>
  );
}
