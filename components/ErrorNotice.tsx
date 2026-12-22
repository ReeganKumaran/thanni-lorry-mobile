import { Linking } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { Notice } from "./Notice";
import { EMERGENCY_NUMBER } from "../constants/safety";
import type { MonitorError } from "../hooks/useJourneyMonitor";
import { speakUrgent } from "../services/speech";

type Props = {
  error: MonitorError;
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
};

/** Opens the dialler with the number filled in. The traveller places the call. */
function dialEmergency(): void {
  Linking.openURL(`tel:${EMERGENCY_NUMBER}`).catch(() => {
    speakUrgent("This device can't make phone calls.");
  });
}

/** A journey monitor failure, with the button that helps with it. */
export function ErrorNotice({ error, onDismiss, style }: Props) {
  const action =
    error.action === "call-emergency"
      ? {
          label: `Call ${EMERGENCY_NUMBER}`,
          onPress: dialEmergency,
          hint: "Opens the phone with the emergency number ready to dial.",
        }
      : error.action === "open-settings"
        ? {
            label: "Open Settings",
            onPress: () => void Linking.openSettings(),
            hint: "Opens AURA's permissions in the system settings.",
          }
        : undefined;

  return (
    <Notice
      message={error.message}
      action={action}
      onDismiss={onDismiss}
      style={style}
    />
  );
}
