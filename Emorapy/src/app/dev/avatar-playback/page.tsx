import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { AvatarPreview } from "@/features/avatar-playback/avatar-preview";
import {
  avatarDevAccess,
  getAnamDemoConfig,
} from "@/features/avatar-playback/dev-access";
import styles from "@/features/avatar-playback/reply-playback.module.css";

export default async function AvatarPlaybackPreviewPage() {
  if (avatarDevAccess(await headers()).status !== 200) notFound();

  return (
    <main className={styles.preview} id="main-content">
      <h1>Avatar playback preview</h1>
      <AvatarPreview live={getAnamDemoConfig() !== null} />
    </main>
  );
}
