import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { PlaceSizeSelector } from "./PlaceSizeSelector";
import { colors, fontSize, fontWeight, radius, space, touchTarget } from "../constants/theme";
import type { PlaceState } from "../hooks/useJourneyMonitor";
import {
  DEFAULT_PLACE_SIZE,
  PLACE_LABELS,
  findPlace,
  metersForSize,
  sizeForMeters,
} from "../types/api";
import type { KnownPlace, PlaceSizeKey } from "../types/api";

type Props = {
  place: PlaceState;
  canSave: boolean;
  /** Save the traveller's current position under this label, at this radius. */
  onSave: (label: string, radiusMeters: number) => void;
  /** Open the OpenStreetMap picker for this label. */
  onPickOnMap: (label: string) => void;
  onRemove: (place: KnownPlace) => void;
};

/** Long enough to hear the prompt and act, short enough not to linger. */
const CONFIRM_REMOVE_MS = 6000;

/** Show what a saved place currently covers, so a resize is an informed choice. */
function describeRadius(place: KnownPlace): string {
  const m = place.radius_meters;
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/**
 * Where AURA should leave you alone.
 *
 * Standing still is only worth asking about somewhere AURA has no reason to
 * expect it. Saving home, the office and college removes almost every false
 * prompt, so this sits on the journey screen rather than buried in settings.
 */
export function PlacePanel({ place, canSave, onSave, onPickOnMap, onRemove }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [size, setSize] = useState<PlaceSizeKey>(DEFAULT_PLACE_SIZE);
  // Removing is a second tap rather than a dialog, like ending a journey.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  useEffect(() => {
    if (confirmingId === null) return;
    const timer = setTimeout(() => setConfirmingId(null), CONFIRM_REMOVE_MS);
    return () => clearTimeout(timer);
  }, [confirmingId]);

  const findSaved = (label: string) => findPlace(place.saved, label);

  // Standing inside a place is exactly when its radius feels wrong, so this
  // stays editable rather than being a dead end.
  if (place.current && !expanded) {
    const here = findSaved(place.current);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`At ${place.current}. Safety checks are paused here.`}
        accessibilityHint="Opens your saved places, to resize or remove one."
        onPress={() => {
          // Start from what it covers now, not from the smallest size.
          if (here) setSize(sizeForMeters(here.radius_meters));
          setExpanded(true);
        }}
        style={({ pressed }) => [
          styles.container,
          styles.atPlace,
          pressed && styles.pressed,
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.atPlaceTitle}>At {place.current}</Text>
          <Text style={styles.link}>Change</Text>
        </View>
        <Text style={styles.atPlaceDetail}>
          AURA won&apos;t check in while you&apos;re here. Still watching for an SOS.
        </Text>
      </Pressable>
    );
  }

  const allSaved = PLACE_LABELS.every((label) => findSaved(label));

  // Nothing left to prompt for: collapse to a line that can be reopened.
  if (allSaved && !expanded) {
    const names = place.saved.map((p) => p.label);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Saved places: ${names.join(", ")}.`}
        accessibilityHint="Opens your saved places, to change or remove one."
        onPress={() => setExpanded(true)}
        style={({ pressed }) => [
          styles.container,
          styles.collapsed,
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.collapsedText} numberOfLines={1}>
          {names.join(" · ")} saved
        </Text>
        <Text style={styles.link}>Change</Text>
      </Pressable>
    );
  }

  // Anything saved under another name is listed too. It still pauses checks, so
  // it has to be somewhere it can be seen and removed.
  const others = place.saved
    .map((p) => p.label)
    .filter((label) => !PLACE_LABELS.some((l) => l.toLowerCase() === label.toLowerCase()));
  const busy = place.busyLabel !== null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Somewhere you stop often?
        </Text>
        {expanded ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Done editing places"
            onPress={() => setExpanded(false)}
            style={({ pressed }) => [styles.linkTarget, pressed && styles.pressed]}
          >
            <Text style={styles.link}>Done</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={styles.detail}>
        Save it and AURA stops asking whether you&apos;re safe while you&apos;re there.
      </Text>

      <Text style={styles.sizeLabel}>Area to cover</Text>
      <PlaceSizeSelector value={size} onChange={setSize} disabled={busy} />

      {[...PLACE_LABELS, ...others].map((label) => {
        const saved = findSaved(label);
        const confirming = saved !== undefined && confirmingId === saved.id;
        const thisBusy = place.busyLabel?.toLowerCase() === label.toLowerCase();
        return (
          <View key={label} style={styles.place}>
            <View style={styles.placeHeader}>
              <Text style={styles.placeName} numberOfLines={1}>
                {label}
              </Text>
              <Text style={styles.placeRadius} numberOfLines={1}>
                {saved ? `Covers ${describeRadius(saved)}` : "Not saved yet"}
              </Text>
              {saved ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    confirming ? `Tap again to remove ${label}` : `Remove ${label}`
                  }
                  accessibilityHint="AURA starts checking in there again."
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    if (confirming) {
                      setConfirmingId(null);
                      onRemove(saved);
                    } else {
                      setConfirmingId(saved.id);
                    }
                  }}
                  style={({ pressed }) => [styles.linkTarget, pressed && styles.pressed]}
                >
                  <Text style={[styles.link, styles.remove]}>
                    {confirming ? "Tap to confirm" : "Remove"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <View style={styles.placeActions}>
              <AccessibleButton
                label="Use here"
                variant="secondary"
                busy={thisBusy}
                disabled={!canSave || busy}
                onPress={() => onSave(label, metersForSize(size))}
                style={styles.button}
                accessibilityHint={`Saves where you are standing now as ${label}.`}
              />
              <AccessibleButton
                label="On map"
                variant="secondary"
                disabled={busy}
                onPress={() => onPickOnMap(label)}
                style={styles.button}
                accessibilityHint={`Search OpenStreetMap or drop a pin to set ${label}.`}
              />
            </View>
          </View>
        );
      })}

      {!canSave ? (
        <Text style={styles.detail}>
          Waiting for a GPS fix — you can still set a place on the map.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: space.tight,
    padding: space.default,
  },
  pressed: {
    opacity: 0.6,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.tight,
    justifyContent: "space-between",
  },
  atPlace: {
    borderColor: colors.statusSafe,
  },
  atPlaceTitle: {
    color: colors.statusSafe,
    flex: 1,
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
  },
  atPlaceDetail: {
    color: colors.textSecondary,
    fontSize: fontSize.body,
    lineHeight: 22,
  },
  collapsed: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: touchTarget.comfortable,
    paddingVertical: space.compact,
  },
  collapsedText: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.body,
  },
  link: {
    color: colors.statusInfo,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  linkTarget: {
    justifyContent: "center",
    minHeight: touchTarget.min,
    paddingLeft: space.tight,
  },
  remove: {
    color: colors.statusRisk,
    fontSize: fontSize.meta,
  },
  title: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
  },
  detail: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    lineHeight: 19,
  },
  sizeLabel: {
    color: colors.text,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.medium,
    paddingTop: space.tight,
  },
  place: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: space.micro,
    marginTop: space.tight,
    paddingTop: space.tight,
  },
  placeHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.tight,
    minHeight: touchTarget.min,
  },
  placeName: {
    color: colors.text,
    flexShrink: 1,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  placeRadius: {
    color: colors.textSecondary,
    flex: 1,
    fontSize: fontSize.meta,
  },
  placeActions: {
    flexDirection: "row",
    gap: space.tight,
  },
  button: {
    flex: 1,
    minHeight: touchTarget.min + space.tight,
    paddingHorizontal: space.micro,
    paddingVertical: space.tight,
  },
});
