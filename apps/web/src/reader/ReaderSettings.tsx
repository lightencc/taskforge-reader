import {
  WIKI_MODEL_KEYS,
  wikiModelChoices,
  resolveWikiChoice,
  resolveWikiModel,
} from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import { useEnvironmentProviders } from "../state/environments";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../components/settings/useScopedSettings";
import { providerInstanceEntriesFor } from "../providerInstances";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { TraitsPicker } from "../components/chat/TraitsPicker";
import { Button } from "../components/ui/button";
import { useGT } from "gt-react";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { useRememberPanel } from "./readerSurface";
import { useAllowReaderCommands } from "./useReaderCommands";

function useWikiModelCatalog() {
  const settings = useScopedSettings();
  const { environment, target, targets } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const projectId = target?.projectId ?? null;
  const snapshots = useEnvironmentProviders();
  const providers = environmentId ? (snapshots.get(environmentId) ?? []) : [];
  const choices = wikiModelChoices(settings, providers, projectId);
  const available = providers.flatMap((provider) => {
    const models = choices
      .filter((c) => c.instanceId === provider.instanceId)
      .map((c) => ({
        ...c.model,
        capabilities: c.model.capabilities && {
          ...c.model.capabilities,
          optionDescriptors: c.model.capabilities.optionDescriptors?.filter(
            (d) => d.id === c.optionId,
          ),
        },
      }));
    return models.length ? [{ ...provider, models }] : [];
  });
  const entries = providerInstanceEntriesFor(available, settings, projectId);
  const modelOptions = new Map(available.map((p) => [p.instanceId, p.models]));
  const others = targets.filter((t) => t !== target);
  return { settings, environmentId, choices, entries, modelOptions, others, snapshots };
}

function WikiModelRow({
  tier,
  title,
  description,
  catalog,
}: {
  tier: keyof typeof WIKI_MODEL_KEYS;
  title: string;
  description: string;
  catalog: ReturnType<typeof useWikiModelCatalog>;
}) {
  const gt = useGT();
  const update = useUpdateScopedSettings();
  const key = WIKI_MODEL_KEYS[tier];
  const { settings, environmentId, choices, entries, modelOptions, others, snapshots } = catalog;
  const mixedOverrides = useScopedSettingsMixed([key]);
  const selected = resolveWikiChoice(settings, choices, tier);
  const mixed =
    mixedOverrides ||
    others.some(
      (target) =>
        !Equal.equals(
          selected,
          resolveWikiModel(
            target.settings,
            snapshots.get(target.environmentId) ?? [],
            target.projectId,
            tier,
          ),
        ),
    );
  const current = choices.find(
    (c) => c.instanceId === selected?.instanceId && c.model.slug === selected.model,
  );
  const entry = entries.find((e) => e.instanceId === current?.instanceId);
  const first = choices[0];
  return (
    <SettingsRow
      serverScoped
      settingKeys={[key]}
      mixed={mixed}
      title={title}
      description={description}
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {first ? (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={selected?.instanceId ?? first.instanceId}
              model={selected?.model ?? first.model.slug}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={title}
              {...(mixed
                ? { triggerLabel: gt`Mixed` }
                : !selected
                  ? { triggerLabel: gt`Choose a model` }
                  : current?.driver === "antigravity"
                    ? { triggerLabel: current.model.name }
                    : {})}
              onInstanceModelChange={(instanceId, model) =>
                update({ [key]: { instanceId, model } })
              }
            />
          ) : (
            <Button size="sm" variant="outline" disabled aria-label={title}>
              {settings[key]?.model ?? gt`Choose a model`}
            </Button>
          )}
          {!mixed && selected && entry && current?.efforts.length ? (
            <TraitsPicker
              provider={entry.driverKind}
              models={entry.models}
              model={selected.model}
              modelOptions={selected.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                update({
                  [key]: {
                    ...selected,
                    options: (options ?? []).filter((o) => o.id === current.optionId),
                  },
                })
              }
            />
          ) : null}
          {(settings[key] || mixedOverrides) && (
            <Button size="xs" variant="ghost" onClick={() => update({ [key]: null })}>
              {tier === "standard" ? gt`Use default` : gt`Use standard model`}
            </Button>
          )}
        </div>
      }
    />
  );
}

export function ReaderSettings() {
  const gt = useGT();
  const catalog = useWikiModelCatalog();
  const [remember, setRemember] = useRememberPanel();
  const restore = gt`Remember the right panel state`;
  const [allowed, setAllowed] = useAllowReaderCommands();
  const title = gt`Let AI open code references`;
  return (
    <SettingsSection
      id="reader"
      title={gt`Repository reading`}
      description={
        catalog.choices.length ? undefined : gt`Connect Codex or Gemini 4 Neon to generate a Wiki.`
      }
    >
      <WikiModelRow
        catalog={catalog}
        tier="standard"
        title={gt`Standard Wiki tasks`}
        description={gt`Writes multi-file topics. Other tasks use this model unless you choose a different one below.`}
      />
      <WikiModelRow
        catalog={catalog}
        tier="simple"
        title={gt`Simple Wiki tasks`}
        description={gt`Writes small topics covering up to three files and checks citations in groups.`}
      />
      <WikiModelRow
        catalog={catalog}
        tier="complex"
        title={gt`Complex Wiki tasks`}
        description={gt`Plans the Wiki, writes chapter summaries, architecture and workflows, reviews the full Wiki and revises drafts.`}
      />
      <SettingsRow
        title={title}
        devicePreference
        description={gt`Only the active conversation can open code in the right panel. You can always open references yourself.`}
        control={<Switch checked={allowed} onCheckedChange={setAllowed} aria-label={title} />}
      />
      <SettingsRow
        title={restore}
        devicePreference
        description={gt`When off, the right panel starts closed when you return to reading.`}
        control={<Switch checked={remember} onCheckedChange={setRemember} aria-label={restore} />}
      />
    </SettingsSection>
  );
}
