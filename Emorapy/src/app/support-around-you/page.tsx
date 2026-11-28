import {
  ArrowUpRight,
  Chats,
  FirstAidKit,
  Lifebuoy,
  UsersThree,
} from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";

import { ResourcePage } from "@/features/support-around-you/resource-page";
import styles from "@/features/support-around-you/standalone-support.module.css";
import { SupportExamples } from "@/features/support-around-you/support-examples";
import {
  englandSupportResources,
  englandUrgentSupportSource,
} from "@/shared/support-resources/catalog";

export const metadata: Metadata = { title: "Support around you" };

const directoryIcons = {
  gp: FirstAidKit,
  "talking-therapies": Chats,
  community: UsersThree,
};

export default function SupportAroundYouPage() {
  return (
    <ResourcePage
      title="Support around you"
      description="Find mental health support in England and explore examples of what support can look like."
      appearance="support-directory"
    >
      <section className={styles.official} aria-labelledby="england-support">
        <div className={styles.officialHeader}>
          <h2 id="england-support">Find real support in England</h2>
          <a className={styles.urgent} href={englandUrgentSupportSource.href}>
            <Lifebuoy aria-hidden="true" size={19} weight="bold" />
            Get urgent help from the NHS
            <ArrowUpRight aria-hidden="true" size={15} weight="bold" />
          </a>
        </div>
        <ul className={styles.officialLinks}>
          {englandSupportResources.map(({ id, linkLabel, source }) => {
            const Icon = directoryIcons[id];
            return (
              <li key={id}>
                <a href={source.href}>
                  <Icon aria-hidden="true" size={22} weight="duotone" />
                  <span>{linkLabel}</span>
                  <ArrowUpRight aria-hidden="true" size={16} weight="bold" />
                </a>
              </li>
            );
          })}
        </ul>
      </section>
      <SupportExamples />
    </ResourcePage>
  );
}
