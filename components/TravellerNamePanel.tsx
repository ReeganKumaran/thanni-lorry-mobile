/**
 * The name a trusted contact or an operator sees instead of a journey id.
 *
 * Optional by design. Nothing about the monitoring changes if it is left blank
 * — the backend reaches the same safety verdict either way — so the copy says
 * so rather than implying the traveller has to identify themselves to be kept
 * safe (AURA_DESIGN.md §30, §40).
 */
import { useEffect, useState } from "react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { TextField } from "./TextField";
import { getDeviceLabel, getTravellerName, setTravellerName } from "../services/device";
import { colors, fontSize, fontWeight, radius, space } from "../constants/theme";

export function TravellerNamePanel() {
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);

  useEffect(() => {
    void getTravellerName().then((stored) => {
      setSaved(stored);
      // Reading the file takes a moment; never overwrite what is being typed.
      setName((typed) => typed || (stored ?? ""));
    });
  }, []);

  const changed = (saved ?? "") !== name.trim();

  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    const next = name.trim();
    const stored = await setTravellerName(next.length > 0 ? next : null);
    setSaved(next.length > 0 ? next : null);
    setBusy(false);

    const line = !stored
      ? "Saved for now, but this phone couldn't keep it. You'll need to enter it again next time."
      : next.length > 0
        ? "Name saved."
        : "Name removed.";
    setOutcome(line);
    AccessibilityInfo.announceForAccessibility(line);
  }

  return (
    <View style={styles.panel}>
      <Text accessibilityRole="header" style={styles.label}>
        Your name
      </Text>
      <Text style={styles.help}>
        Shown to your trusted contact if AURA has to call them. Leave it blank if
        you would rather not — you are monitored exactly the same either way.
      </Text>

      <TextField
        value={name}
        onChangeText={(next) => {
          setName(next);
          setOutcome(null);
        }}
        onSubmitEditing={() => void save()}
        placeholder="Optional"
        maxLength={60}
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        returnKeyType="done"
        accessibilityLabel="Your name, optional"
        style={styles.input}
      />

      <Text style={styles.help}>This phone: {getDeviceLabel()}</Text>

      {changed ? (
        <AccessibleButton
          label={name.trim().length > 0 ? "Save name" : "Remove name"}
          onPress={() => void save()}
          busy={busy}
          busyLabel="Saving…"
          variant="secondary"
        />
      ) : outcome ? (
        <Text style={styles.outcome}>{outcome}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.default,
    gap: space.tight,
  },
  label: {
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
    color: colors.text,
  },
  help: { fontSize: fontSize.meta, color: colors.textSecondary, lineHeight: 19 },
  input: { backgroundColor: colors.background },
  outcome: { fontSize: fontSize.meta, color: colors.text, lineHeight: 19 },
});
