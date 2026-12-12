import { useGT } from "gt-react";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { useRememberPanel } from "./readerSurface";
import { useAllowReaderCommands } from "./useReaderCommands";

export function ReaderSettings() {
  const gt = useGT();
  const [remember, setRemember] = useRememberPanel();
  const restore = gt`Remember the right panel state`;
  const [allowed, setAllowed] = useAllowReaderCommands();
  const title = gt`Let AI open code references`;
  return (
    <SettingsSection id="reader" title={gt`Repository reading`}>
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
