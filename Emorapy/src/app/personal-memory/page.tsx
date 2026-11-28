import { SupportMemory } from "@/features/support-memory/support-memory";
import { SupportWorkspacePage } from "@/features/support-memory/support-workspace-page";

export const dynamic = "force-dynamic";

export const metadata = { title: "Memory | Mental Support" };

export default function PersonalMemoryPage() {
  return (
    <SupportWorkspacePage title="Memory">
      {(principalId) => (
        <SupportMemory key={principalId} principalId={principalId} />
      )}
    </SupportWorkspacePage>
  );
}
