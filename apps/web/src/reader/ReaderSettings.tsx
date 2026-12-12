import { useGT } from "gt-react";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { useAllowReaderCommands } from "./useReaderCommands";

export function ReaderSettings() {
  const gt = useGT();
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
    </SettingsSection>
  );
}
