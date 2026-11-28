import { productName } from "@/features/mental-support/brand";
import { SupportMemory } from "@/features/support-memory/support-memory";
import { SupportWorkspacePage } from "@/features/support-memory/support-workspace-page";

export const dynamic = "force-dynamic";

export const metadata = { title: `Memory | ${productName}` };

export default function PersonalMemoryPage() {
  return (
    <SupportWorkspacePage title="Memory">
      {(principalId) => (
        <SupportMemory key={principalId} principalId={principalId} />
      )}
    </SupportWorkspacePage>
  );
}
