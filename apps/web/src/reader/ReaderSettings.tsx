import { useGT } from "gt-react";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { useRememberPanel } from "./readerSurface";
import { useAllowReaderCommands } from "./useReaderCommands";

export function ReaderSettings() {
  const gt = useGT();
  const [remember, setRemember] = useRememberPanel();
  const restore = gt`Remember whether the right panel was open`;
  const [allowed, setAllowed] = useAllowReaderCommands();
  const title = gt`Allow agents to open code automatically`;
  return (
    <SettingsSection id="reader" title={gt`Repository reading`}>
      <SettingsRow
        title={title}
        devicePreference
        description={gt`Only the conversation you are viewing can open a code reference in the right panel.`}
        control={<Switch checked={allowed} onCheckedChange={setAllowed} aria-label={title} />}
      />
      <SettingsRow
        title={restore}
        devicePreference
        control={<Switch checked={remember} onCheckedChange={setRemember} aria-label={restore} />}
      />
    </SettingsSection>
  );
}
