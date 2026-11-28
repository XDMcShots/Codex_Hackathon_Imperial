import { productName } from "@/features/mental-support/brand";
import { SupportWorkspacePage } from "@/features/support-memory/support-workspace-page";
import { SupportTodo } from "@/features/support-todo/support-todo";

export const dynamic = "force-dynamic";

export const metadata = { title: `To-do | ${productName}` };

export default function TodoPage() {
  return (
    <SupportWorkspacePage title="To-do">
      {(principalId) => (
        <SupportTodo key={principalId} principalId={principalId} />
      )}
    </SupportWorkspacePage>
  );
}
