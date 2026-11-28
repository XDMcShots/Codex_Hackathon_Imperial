"use client";

import {
  ArrowUpRight,
  Chats,
  FirstAidKit,
  MapPin,
  UsersThree,
} from "@phosphor-icons/react";
import { useId, useState } from "react";

import {
  englandSupportResources,
  englandUrgentSupportSource,
} from "@/shared/support-resources/catalog";

import styles from "./support-directory.module.css";

type ResourceId = (typeof englandSupportResources)[number]["id"];

const pinIcon = {
  gp: FirstAidKit,
  "talking-therapies": Chats,
  community: UsersThree,
} satisfies Record<ResourceId, typeof Chats>;

export function SupportDirectory({
  compact = false,
}: Readonly<{ compact?: boolean }>) {
  const id = useId();
  const mapTitle = `${id}-map-title`;
  const mapCaption = `${id}-map-caption`;
  const optionsTitle = `${id}-options-title`;
  const resultsId = `${id}-results`;
  const [selection, setSelection] = useState<ResourceId | null>(null);
  const selectedResource = englandSupportResources.find(
    (resource) => resource.id === selection,
  );
  const resources = selectedResource
    ? [selectedResource]
    : englandSupportResources;

  function toggleSelection(id: ResourceId) {
    setSelection((current) => (current === id ? null : id));
  }

  return (
    <div className={compact ? styles.compactDirectory : styles.directory}>
      <section className={styles.mapPanel} aria-labelledby={mapTitle}>
        <div className={styles.mapHeader}>
          <MapPin aria-hidden="true" size={22} weight="duotone" />
          <div>
            <h2 id={mapTitle}>
              {compact ? "Example map · London, England" : "London, England"}
            </h2>
            <p id={mapCaption}>
              {compact
                ? "Pins represent types of support."
                : "Example map. Pins represent support types."}
            </p>
          </div>
        </div>
        <div
          className={styles.map}
          role="group"
          aria-label="Support map pins"
          aria-describedby={mapCaption}
        >
          <div className={styles.streetGrid} aria-hidden="true" />
          <div className={styles.river} aria-hidden="true" />
          {englandSupportResources.map(({ id, category }) => {
            const Icon = pinIcon[id];
            return (
              <button
                key={id}
                type="button"
                className={styles.pin}
                data-resource={id}
                aria-label={`${category} map pin`}
                aria-pressed={selection === id}
                aria-controls={resultsId}
                onClick={() => toggleSelection(id)}
              >
                <span className={styles.pinHead}>
                  <Icon aria-hidden="true" size={22} weight="bold" />
                </span>
                <span className={styles.pinLabel}>{category}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby={optionsTitle}>
        <h2 className={styles.resultsTitle} id={optionsTitle}>
          {compact ? "Support Around You · England" : "Support options"}
        </h2>
        <div
          className={styles.filters}
          role="group"
          aria-label="Filter support options"
        >
          <button
            type="button"
            className={styles.filter}
            aria-pressed={selection === null}
            aria-controls={resultsId}
            onClick={() => setSelection(null)}
          >
            All
          </button>
          {englandSupportResources.map(({ id, category }) => (
            <button
              key={id}
              type="button"
              className={styles.filter}
              aria-pressed={selection === id}
              aria-controls={resultsId}
              onClick={() => setSelection(id)}
            >
              {category}
            </button>
          ))}
        </div>
        <p className="sr-only" role="status">
          {selectedResource
            ? `Showing ${selectedResource.title}.`
            : `Showing all ${englandSupportResources.length} support options.`}
        </p>
        <ul className={styles.results} id={resultsId}>
          {resources.map(({ id, title, description, linkLabel, source }) => (
            <li className={styles.result} key={id}>
              <h3>{title}</h3>
              <p>{description}</p>
              <a className={styles.sourceLink} href={source.href}>
                {linkLabel}
                <ArrowUpRight aria-hidden="true" size={16} weight="bold" />
              </a>
            </li>
          ))}
        </ul>
        <aside className={styles.urgent} aria-label="Urgent support">
          <a
            className={styles.sourceLink}
            href={englandUrgentSupportSource.href}
          >
            Get urgent help from the NHS
            <ArrowUpRight aria-hidden="true" size={16} weight="bold" />
          </a>
        </aside>
      </section>
    </div>
  );
}
