import Image from "next/image";

import type { CompanionPet } from "@/shared/contracts/companion";

import styles from "./companion.module.css";

export function CompanionAvatar({
  pet,
  animate = false,
  className = "",
}: Readonly<{
  pet: CompanionPet;
  animate?: boolean;
  className?: string | undefined;
}>) {
  return (
    <span className={`${styles.avatar} ${className}`} aria-hidden="true">
      <span
        className={styles.sprite}
        data-companion-pet={pet}
        data-animate={animate || undefined}
      >
        <Image
          src={`/brand-assets/companions/${pet}.webp`}
          alt=""
          width={192}
          height={192}
          loading={animate ? "eager" : "lazy"}
          unoptimized
        />
      </span>
    </span>
  );
}
