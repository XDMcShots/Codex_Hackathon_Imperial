import Image from "next/image";
import type { ReactNode } from "react";

import standby from "../../../public/avatar-playback/mia-studio-standby.webp";
import styles from "./homepage.module.css";

export function HomepageMiaStage({
  live = false,
  children,
}: {
  live?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={styles.miaStage} data-live={live}>
      <Image
        src={standby}
        alt=""
        fill
        sizes="(max-width: 1536px) 94vw, 1440px"
      />
      {children}
    </div>
  );
}
