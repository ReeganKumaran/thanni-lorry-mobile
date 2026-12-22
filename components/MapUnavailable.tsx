import { StyleSheet, Text, View } from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { colors, fontSize, fontWeight, space } from "../constants/theme";

type Props = {
  /** What still works without the map. */
  detail: string;
  onRetry: () => void;
  /** Side by side, for the journey's short map strip. */
  compact?: boolean;
};

/**
 * Drawn over a map whose library could not be downloaded. Without it a phone
 * with no signal shows an empty grey box, which looks like the app has died.
 */
export function MapUnavailable({ detail, onRetry, compact = false }: Props) {
  const align = compact ? styles.alignStart : null;

  return (
    <View style={[styles.container, compact && styles.compact]}>
      <View style={compact ? styles.compactWords : styles.words}>
        <Text style={[styles.title, align]}>The map couldn&apos;t load</Text>
        <Text style={[styles.detail, align]}>{detail}</Text>
      </View>
      <AccessibleButton
        label="Try again"
        variant="secondary"
        onPress={onRetry}
        accessibilityHint="Loads the map again."
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    backgroundColor: colors.surfaceMuted,
    gap: space.compact,
    justifyContent: "center",
    padding: space.default,
  },
  compact: {
    flexDirection: "row",
  },
  words: {
    gap: space.compact,
  },
  compactWords: {
    flex: 1,
    gap: space.micro,
  },
  alignStart: {
    textAlign: "left",
  },
  title: {
    color: colors.text,
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
    textAlign: "center",
  },
  detail: {
    color: colors.textSecondary,
    fontSize: fontSize.body,
    lineHeight: 22,
    textAlign: "center",
  },
});
