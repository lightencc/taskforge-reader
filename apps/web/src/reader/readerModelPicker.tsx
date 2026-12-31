import type { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { normalizeModelSlug } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { type AppModelOption, getAppModelOptionsForInstance } from "../modelSelection";
import type { ProviderInstanceEntry } from "../providerInstances";

export interface ReaderModelPickerConfig {
  readonly environmentId: EnvironmentId;
  readonly workspaceCwd: string | null;
  readonly settings: UnifiedSettings;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeDriver: ProviderDriverKind;
  readonly model: string;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly lockedContinuationGroupKey?: string | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly getModelDisabledReason?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => string | null;
  readonly onSelectModel: (instanceId: ProviderInstanceId, model: string) => void;
}

export function ReaderModelPicker({
  config,
  size = "xs",
  disabled = false,
}: {
  config: ReaderModelPickerConfig | undefined;
  size?: "xs" | "sm";
  disabled?: boolean;
}) {
  const gt = useGT();
  if (!config || config.instanceEntries.length === 0) return null;

  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
  for (const entry of config.instanceEntries) {
    modelOptionsByInstance.set(
      entry.instanceId,
      getAppModelOptionsForInstance(
        config.settings,
        entry,
        entry.instanceId === config.activeInstanceId ? config.model : null,
      ),
    );
  }

  const currentOptions = modelOptionsByInstance.get(config.activeInstanceId) ?? [];
  const resolvedModel = currentOptions.some((option) => option.slug === config.model)
    ? config.model
    : (normalizeModelSlug(config.model, config.activeDriver) ?? config.model);

  return (
    <ProviderModelPicker
      environmentId={config.environmentId}
      workspaceCwd={config.workspaceCwd}
      activeInstanceId={config.activeInstanceId}
      model={resolvedModel}
      lockedProvider={config.lockedProvider}
      lockedContinuationGroupKey={config.lockedContinuationGroupKey ?? null}
      instanceEntries={config.instanceEntries}
      modelOptionsByInstance={modelOptionsByInstance}
      size={size}
      compact={false}
      isComposerOwned
      disabled={disabled}
      popupAlign="end"
      triggerAriaLabel={gt`Choose model`}
      {...(config.getModelDisabledReason
        ? { getModelDisabledReason: config.getModelDisabledReason }
        : {})}
      onInstanceModelChange={config.onSelectModel}
    />
  );
}
