"use client";

import {
  ArrowUpRight,
  Chats,
  FirstAidKit,
  MapPin,
  UsersThree,
} from "@phosphor-icons/react";
import { useState } from "react";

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

export function SupportDirectory() {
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
    <div className={styles.directory}>
      <section className={styles.mapPanel} aria-labelledby="support-map-title">
        <div className={styles.mapHeader}>
          <MapPin aria-hidden="true" size={22} weight="duotone" />
          <div>
            <h2 id="support-map-title">London, England</h2>
            <p id="support-map-caption">
              Example map. Pins represent support types.
            </p>
          </div>
        </div>
        <div
          className={styles.map}
          role="group"
          aria-label="Support map pins"
          aria-describedby="support-map-caption"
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
                aria-controls="support-results"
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

      <section aria-labelledby="support-options-title">
        <h2 className={styles.resultsTitle} id="support-options-title">
          Support options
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
            aria-controls="support-results"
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
              aria-controls="support-results"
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
        <ul className={styles.results} id="support-results">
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
