import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { ConnectionBadge } from "../components/ConnectionBadge";
import { ErrorNotice } from "../components/ErrorNotice";
import { HoldButton } from "../components/HoldButton";
import { CheckPathButton, JourneyCamera } from "../components/JourneyCamera";
import {
  PANIC_GESTURE_HINT,
  isPanicGestureSupported,
  subscribeToPanicKeys,
} from "../services/panicKeys";
import { JourneyMap } from "../components/JourneyMap";
import { JourneyStats } from "../components/JourneyStats";
import { Notice } from "../components/Notice";
import { PlacePanel } from "../components/PlacePanel";
import { PlacePickerModal } from "../components/PlacePickerModal";
import { VoiceButton } from "../components/VoiceButton";
import { TelemetryPanel } from "../components/TelemetryPanel";
import { isCalm, presentSafetyState } from "../constants/safety";
import {
  colors,
  fontSize,
  fontWeight,
  radius,
  space,
  touchTarget,
} from "../constants/theme";
import type { JourneyMonitor, Telemetry } from "../hooks/useJourneyMonitor";
import { useCameraPerception } from "../hooks/useCameraPerception";
import { useVoiceControl } from "../hooks/useVoiceControl";
import { remainingRouteMeters } from "../services/routing";
import { speak } from "../services/speech";
import { findPlace } from "../types/api";

type Props = {
  monitor: JourneyMonitor;
};

/**
 * The active journey.
 *
 * AURA_DESIGN.md section 09: the map dominates while the journey is normal, and
 * the detail below it stays short. Anything the traveller does not need at a
 * glance sits behind "Details" rather than crowding the screen.
 */
export function JourneyScreen({ monitor }: Props) {
  const {
    journey,
    safetyState,
    telemetry,
    lastReading,
    trail,
    plannedRoute,
    fix,
    online,
    queuedReadings,
    respondingWith,
    error,
    respond,
    stop,
    place,
    savePlace,
    removePlace,
    dismissError,
  } = monitor;

  const [pickingLabel, setPickingLabel] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [noRouteDismissed, setNoRouteDismissed] = useState(false);
  const sheetRef = useRef<ScrollView>(null);
  const detailsTopRef = useRef(0);

  // Ending a journey stops safety monitoring, so it asks once — but as a second
  // tap rather than a dialog, which would be its own thing to dismiss.
  const [confirmEnd, setConfirmEnd] = useState(false);

  // Volume down five times quickly raises the same SOS, silently. The
  // on-screen hold sounds an alarm on purpose; this is the path for when being
  // heard is itself the danger.
  useEffect(() => {
    return subscribeToPanicKeys(() => respond("HELP", { silent: true }));
  }, [respond]);

  // Bring the details into view: on a small screen they open below the fold.
  useEffect(() => {
    if (!showDetails) return;
    const timer = setTimeout(
      () => sheetRef.current?.scrollTo({ y: detailsTopRef.current, animated: true }),
      50,
    );
    return () => clearTimeout(timer);
  }, [showDetails]);

  // An error sits at the top of the sheet, which may be scrolled past it.
  useEffect(() => {
    if (error) sheetRef.current?.scrollTo({ y: 0, animated: true });
  }, [error]);

  useEffect(() => {
    if (!confirmEnd) return;
    // Long enough for a screen reader to announce the confirm prompt and the
    // traveller to act on it, short enough that a stray tap does not linger.
    const timer = setTimeout(() => setConfirmEnd(false), 6000);
    return () => clearTimeout(timer);
  }, [confirmEnd]);

  const destination = journey?.destination.name ?? null;
  const presentation = presentSafetyState(safetyState);
  // Being at a saved place pauses the checks, not an SOS. Once the state is
  // anything but calm it has to show, or "Your trusted contact has been
  // notified" is hidden behind "At Home".
  const restingAt = place.paused && isCalm(safetyState) ? place.current : null;
  const headline = restingAt ? `At ${restingAt}` : presentation.headline;
  const statusColor = restingAt ? colors.statusSafe : presentation.color;

  const hasRoute = plannedRoute.length >= 2;
  const remainingMeters =
    hasRoute && lastReading ? remainingRouteMeters(plannedRoute, lastReading) : null;

  // "Where am I?" — one sentence, per AURA_DESIGN.md section 31.
  const describeLocation = () => {
    if (place.current) return `You're at ${place.current}.`;
    const destinationName = destination ?? "your destination";
    if (telemetry && telemetry.deviationMeters >= 50) {
      return `You're about ${Math.round(telemetry.deviationMeters)} metres off your route to ${destinationName}.`;
    }
    // Without a planned route there is nothing to be "on".
    if (!telemetry || !hasRoute) return `You're on your way to ${destinationName}.`;
    // "How far?" lands here too, so say how far.
    return remainingMeters != null
      ? `You're on route to ${destinationName}, with about ${spokenDistance(remainingMeters)} to go.`
      : `You're on route to ${destinationName}.`;
  };

  // The camera is the last leg of the perception chain: frames go to the edge
  // node, the node's events reach the console over SSE, and what it finds on
  // the ground is spoken here. Speed and safety state are passed through as
  // readings — the node decides the sampling rate and what the hazard is.
  // Declared before the voice control, which needs its scan.
  const perception = useCameraPerception({
    journeyId: journey?.id ?? null,
    speedMps: lastReading?.speed_mps ?? 0,
    safetyState,
    // A full-screen safety check is not the moment to be told about pavement.
    enabled: safetyState !== "CHECKING",
  });

  const voice = useVoiceControl({
    onSafe: () => respond("SAFE"),
    onHelp: () => respond("HELP"),
    onStop: () => void stop(),
    describeLocation,
    // "What's in front of me?" — the same look the button does.
    onScan: perception.scanNow,
  });

  const endJourney = () => {
    if (!confirmEnd) {
      setConfirmEnd(true);
      return;
    }
    setConfirmEnd(false);
    void stop();
    speak("Journey ended. AURA has stopped monitoring.", "navigation", { repeat: true });
  };

  return (
    <View style={styles.screen}>
      {/* Status strip — the one thing that must be readable at a glance. */}
      <View style={styles.statusBar}>
        <View style={styles.statusRow}>
          <View style={styles.statusText}>
            <Text
              accessibilityRole="header"
              // The marker is a shape for the eye. Read out, it is "black circle".
              accessibilityLabel={headline}
              style={[styles.headline, { color: statusColor }]}
            >
              {presentation.marker} {headline}
            </Text>
            {destination ? (
              <Text style={styles.destination} numberOfLines={1}>
                To {destination}
              </Text>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              confirmEnd ? "Tap again to end the journey" : "End journey"
            }
            accessibilityHint="Stops sharing your location with AURA."
            onPress={endJourney}
            style={({ pressed }) => [
              styles.endButton,
              confirmEnd && styles.endButtonConfirm,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.endLabel, confirmEnd && styles.endLabelConfirm]}>
              {confirmEnd ? "Tap to confirm" : "End"}
            </Text>
          </Pressable>
        </View>

        {/* On its own line: beside the headline it left so little room that
            "Your trusted contact has been notified." wrapped word by word. */}
        {!online ? (
          <ConnectionBadge online={online} queuedReadings={queuedReadings} />
        ) : null}
      </View>

      <JourneyMap
        plannedRoute={plannedRoute}
        trail={trail}
        latitude={lastReading?.latitude ?? null}
        longitude={lastReading?.longitude ?? null}
        heading={lastReading?.heading ?? 0}
        safetyState={safetyState}
        places={place.saved}
      />

      {/* Scrolls, so opening the details or a large font size can never push
          the controls below it off the screen. */}
      <ScrollView
        ref={sheetRef}
        style={styles.sheet}
        contentContainerStyle={styles.sheetContent}
        keyboardShouldPersistTaps="handled"
      >
        {error ? <ErrorNotice error={error} onDismiss={dismissError} /> : null}

        {!hasRoute && !noRouteDismissed ? (
          <Notice
            tone="attention"
            message="AURA couldn't plan a route, so it will notice long stops but not a wrong turn."
            onDismiss={() => setNoRouteDismissed(true)}
          />
        ) : null}

        <JourneyStats fix={fix} accuracyMeters={lastReading?.accuracy ?? null} />

        <JourneyCamera perception={perception} />

        {/* Above the voice and SOS controls: this is the everyday question,
            they are the exceptional ones. */}
        <CheckPathButton perception={perception} />

        <View
          onLayout={(event) => {
            detailsTopRef.current = event.nativeEvent.layout.y;
          }}
          style={styles.detailsBlock}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              showDetails ? "Hide journey details" : "Show journey details"
            }
            accessibilityState={{ expanded: showDetails }}
            onPress={() => setShowDetails((open) => !open)}
            style={({ pressed }) => [styles.detailsToggle, pressed && styles.pressed]}
          >
            <Text style={styles.detailsLabel} numberOfLines={1}>
              {restingAt
                ? `At ${restingAt} — checks paused`
                : summarise(telemetry, remainingMeters)}
            </Text>
            <Text style={styles.detailsAction}>{showDetails ? "Hide" : "Details"}</Text>
          </Pressable>

          {showDetails ? (
            <>
              {/* Actionable first; telemetry is reference material. */}
              <PlacePanel
                place={place}
                canSave={lastReading !== null}
                onSave={(label, radiusMeters) =>
                  void savePlace(label, undefined, radiusMeters)
                }
                onPickOnMap={(label) => setPickingLabel(label)}
                onRemove={(target) => void removePlace(target)}
              />
              <TelemetryPanel
                telemetry={telemetry}
                etaSeconds={journey?.route.eta_seconds ?? null}
                distanceMeters={journey?.route.distance_meters ?? null}
                remainingMeters={remainingMeters}
              />
            </>
          ) : null}
        </View>
      </ScrollView>

      {/* Always on screen, always in the same place: these two have to be found
          by memory, by someone who may not be looking. */}
      <View style={styles.footer}>
        <VoiceButton
          listening={voice.listening}
          onPress={voice.listen}
          lastHeard={voice.lastHeard}
        />

        {/* Held, not tapped: this notifies a trusted contact and opens an
            incident, and there is no quiet undo. */}
        <HoldButton
          label="I need help"
          holdingLabel="Keep holding"
          busy={respondingWith === "HELP"}
          busyLabel="Calling for help…"
          onActivate={() => respond("HELP")}
          accessibilityHint="Notifies your trusted contact."
        />

        {isPanicGestureSupported ? (
          <Text style={styles.panicHint}>{PANIC_GESTURE_HINT}</Text>
        ) : null}
      </View>

      <PlacePickerModal
        visible={pickingLabel !== null}
        label={pickingLabel ?? ""}
        current={findPlace(place.saved, pickingLabel ?? "") ?? null}
        position={lastReading ?? journey?.origin ?? null}
        busy={place.busyLabel !== null}
        onCancel={() => setPickingLabel(null)}
        onConfirm={(latitude, longitude, radiusMeters) => {
          const label = pickingLabel;
          setPickingLabel(null);
          if (label) void savePlace(label, { latitude, longitude }, radiusMeters);
        }}
      />
    </View>
  );
}

function formatDistance(meters: number): string {
  // To the nearest ten: GPS is not better than that, and neither is a walker.
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function spokenDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} metres`;
  return `${(meters / 1000).toFixed(1)} kilometres`;
}

/** One short line, per AURA_DESIGN.md section 26: "420 m off route" beats a chart. */
function summarise(telemetry: Telemetry | null, remainingMeters: number | null): string {
  if (telemetry && telemetry.deviationMeters >= 50) {
    return `${Math.round(telemetry.deviationMeters)} m off route`;
  }
  if (telemetry && telemetry.inactivitySeconds >= 60) {
    const minutes = Math.round(telemetry.inactivitySeconds / 60);
    return `Stopped for ${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  return remainingMeters != null
    ? `About ${formatDistance(remainingMeters)} to go`
    : "On your way";
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  pressed: {
    opacity: 0.6,
  },
  statusBar: {
    gap: space.tight,
    paddingHorizontal: space.default,
    paddingVertical: space.tight,
  },
  statusRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.compact,
  },
  statusText: {
    flex: 1,
  },
  headline: {
    fontSize: fontSize.section,
    fontWeight: fontWeight.semibold,
    // "Your trusted contact has been notified." must never be truncated.
    lineHeight: 27,
  },
  destination: {
    color: colors.textSecondary,
    fontSize: fontSize.body,
  },
  endButton: {
    justifyContent: "center",
    minHeight: touchTarget.min,
    paddingHorizontal: space.compact,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  endButtonConfirm: {
    borderColor: colors.statusRisk,
    backgroundColor: colors.surfaceMuted,
  },
  endLabel: {
    color: colors.text,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  endLabelConfirm: {
    fontWeight: fontWeight.semibold,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    // As tall as its content while there is room, then it scrolls.
    flexGrow: 0,
    flexShrink: 1,
  },
  sheetContent: {
    gap: space.compact,
    padding: space.default,
  },
  footer: {
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: space.compact,
    paddingBottom: space.default,
    paddingHorizontal: space.default,
    paddingTop: space.compact,
  },
  detailsBlock: {
    gap: space.compact,
  },
  detailsToggle: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: touchTarget.min,
  },
  detailsLabel: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  panicHint: {
    // Not textMuted: this line carries the whole instruction for raising a
    // silent SOS, and #8A8A84 on the sheet is 3.5:1 — below AA for body text.
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    textAlign: "center",
  },
  detailsAction: {
    color: colors.statusInfo,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
});
