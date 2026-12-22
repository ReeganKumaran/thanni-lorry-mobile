import { Pressable, StyleSheet, Text, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { colors, fontSize, fontWeight, radius, space, touchTarget } from "../constants/theme";

type Props = {
  message: string;
  /** "risk" is something that failed; "attention" is something worth knowing. */
  tone?: "risk" | "attention";
  /** The one thing that would help, when there is one. */
  action?: { label: string; onPress: () => void; hint?: string };
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
};

const TONE = {
  risk: { color: colors.statusRisk, marker: "!" },
  attention: { color: colors.statusAttention, marker: "i" },
} as const;

/**
 * One look for everything AURA has to tell the traveller about itself.
 *
 * The coloured edge is backed by a marker, so the tone never rests on colour
 * alone (AURA_DESIGN.md section 30). Speaking it is the caller's job: only the
 * caller knows how urgent it is, or whether it has to stay silent.
 */
export function Notice({ message, tone = "risk", action, onDismiss, style }: Props) {
  const { color, marker } = TONE[tone];

  return (
    <View style={[styles.container, { borderColor: color }, style]}>
      <View style={styles.row}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.marker, { backgroundColor: color }]}
        >
          <Text style={styles.markerText} allowFontScaling={false}>
            {marker}
          </Text>
        </View>
        <Text
          accessibilityRole={tone === "risk" ? "alert" : "text"}
          style={styles.message}
        >
          {message}
        </Text>
        {onDismiss ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss this message"
            onPress={onDismiss}
            style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
          >
            <Text style={styles.dismissLabel}>Dismiss</Text>
          </Pressable>
        ) : null}
      </View>

      {action ? (
        <AccessibleButton
          label={action.label}
          variant={tone === "risk" ? "risk" : "secondary"}
          onPress={action.onPress}
          accessibilityHint={action.hint}
        />
      ) : null}
    </View>
  );
}

const MARKER_SIZE = 22;

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: space.compact,
    padding: space.compact,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.compact,
  },
  marker: {
    alignItems: "center",
    borderRadius: MARKER_SIZE / 2,
    height: MARKER_SIZE,
    justifyContent: "center",
    width: MARKER_SIZE,
  },
  markerText: {
    color: colors.onActionPrimary,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.semibold,
  },
  message: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.body,
    lineHeight: 22,
  },
  dismiss: {
    justifyContent: "center",
    minHeight: touchTarget.min,
    paddingHorizontal: space.micro,
  },
  dismissLabel: {
    color: colors.statusInfo,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.medium,
  },
  pressed: {
    opacity: 0.6,
  },
});
