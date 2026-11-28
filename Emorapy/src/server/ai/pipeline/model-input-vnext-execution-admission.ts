import type { ModelInputVNextMode } from "@/server/config/model-input-vnext-environment";

export type ModelInputVNextExecutionAdmission = Readonly<{
  mode: ModelInputVNextMode;
}>;

export function createModelInputVNextExecutionAdmission(
  mode: ModelInputVNextMode,
): ModelInputVNextExecutionAdmission {
  return { mode };
}

export function decideModelInputVNextExecutionAdmission(
  admission: ModelInputVNextExecutionAdmission,
): "allowed" | "unsupported_enforced" {
  return admission.mode === "enforced" ? "unsupported_enforced" : "allowed";
}

export const disabledModelInputVNextExecutionAdmission =
  createModelInputVNextExecutionAdmission("disabled");
