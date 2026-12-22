import { useCallback, useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { AccessibleButton } from "../components/AccessibleButton";
import { ErrorNotice } from "../components/ErrorNotice";
import { Notice } from "../components/Notice";
import { PlacePanel } from "../components/PlacePanel";
import { PlacePickerModal } from "../components/PlacePickerModal";
import { VoiceButton } from "../components/VoiceButton";
import { colors, fontSize, fontWeight, radius, space, touchTarget } from "../constants/theme";
import { checkHealth } from "../services/api";
import { checkEdgeHealth } from "../services/perception";
import {
  getApiOrigin,
  getEdgeOrigin,
  hasApiOriginOverride,
  isValidHost,
  setApiOrigin,
} from "../services/config";
import { needsSavedPlace } from "../hooks/useJourneyMonitor";
import type { MonitorError, PlaceState } from "../hooks/useJourneyMonitor";
import { useVoiceControl } from "../hooks/useVoiceControl";
import { findPlace } from "../types/api";
import type { KnownPlace } from "../types/api";

type Props = {
  starting: boolean;
  /** What starting is waiting on right now. */
  startingStep: string | null;
  error: MonitorError | null;
  onStart: (destination: string) => void;
  onDismissError: () => void;
  place: PlaceState;
  savePlace: (
    label: string,
    coords?: { latitude: number; longitude: number },
    radiusMeters?: number,
  ) => void;
  removePlace: (place: KnownPlace) => void;
};

/** Fallbacks until the traveller has saved any places of their own. */
const FALLBACK_DESTINATIONS = ["Home", "Work", "Station"];

const MAX_DESTINATION_LENGTH = 160;

type BackendState = "unknown" | "checking" | "reachable" | "unreachable";

export function HomeScreen({
  starting,
  startingStep,
  error,
  onStart,
  onDismissError,
  place,
  savePlace,
  removePlace,
}: Props) {
  const [pickingLabel, setPickingLabel] = useState<string | null>(null);

  // Saying where you are going is the whole flow for someone who cannot type.
  const voice = useVoiceControl({
    onStart: (spokenDestination) => onStart(spokenDestination),
    describeLocation: () => "You haven't started a journey yet.",
  });

  // Your saved places are the destinations you actually travel to.
  const quickDestinations =
    place.saved.length > 0
      ? place.saved.map((p) => p.label).slice(0, 4)
      : FALLBACK_DESTINATIONS;
  const [destination, setDestination] = useState("");
  const [showBackend, setShowBackend] = useState(false);
  const [host, setHost] = useState(getApiOrigin());
  const [backendState, setBackendState] = useState<BackendState>("unknown");
  const [edgeState, setEdgeState] = useState<BackendState>("unknown");
  const [hostError, setHostError] = useState<string | null>(null);
  const [focused, setFocused] = useState<"destination" | "host" | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const probeRef = useRef(0);

  const trimmed = destination.trim();
  // "home" and "HOME" are both the place called Home.
  const unsavedLabel = needsSavedPlace(trimmed, place.saved)
    ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase()
    : null;

  const probe = useCallback(async () => {
    probeRef.current += 1;
    const mine = probeRef.current;
    setBackendState("checking");
    setEdgeState("checking");
    // Both, before a journey starts. The edge node used to be discovered only
    // when a frame failed mid-walk, which is the worst moment to learn the
    // host is wrong — and the traveller this is built for cannot see the
    // camera strip go quiet.
    const [api, edge] = await Promise.all([checkHealth(), checkEdgeHealth()]);
    // A slow answer about the previous host must not overwrite this one's.
    if (probeRef.current !== mine) return;
    setBackendState(api ? "reachable" : "unreachable");
    setEdgeState(edge ? "reachable" : "unreachable");
  }, []);

  useEffect(() => {
    void probe();
  }, [probe]);

  useEffect(() => {
    if (!error) return;
    // The message is above the button, but saving a place happens well below it.
    scrollRef.current?.scrollTo({ y: 0, animated: true });
    // Most failures here are the backend going away, and "Backend connected"
    // from a minute ago would contradict the message.
    void probe();
  }, [error, probe]);

  const applyHost = (value: string) => {
    if (!isValidHost(value)) {
      setHostError("That doesn't look like a host. Try something like 192.168.1.10:8000.");
      return;
    }
    setHostError(null);
    setHost(setApiOrigin(value));
    onDismissError();
    void probe();
  };

  const chooseDestination = (next: string) => {
    setDestination(next);
    if (error) onDismissError();
  };

  const checking = backendState === "checking" || edgeState === "checking";
  const unreachable = backendState === "unreachable" || edgeState === "unreachable";

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.flex}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <Text style={styles.wordmark}>AURA</Text>
          <Text accessibilityRole="header" style={styles.title}>
            Where are you heading?
          </Text>
          <Text style={styles.subtitle}>
            AURA follows your journey and asks if something looks wrong.
          </Text>
        </View>

        <View style={styles.group}>
          <TextInput
            accessibilityLabel="Destination"
            accessibilityHint="Type where you are travelling to."
            placeholder="Railway Station"
            placeholderTextColor={colors.textMuted}
            value={destination}
            onChangeText={chooseDestination}
            onSubmitEditing={() => {
              if (trimmed) onStart(destination);
            }}
            onFocus={() => setFocused("destination")}
            onBlur={() => setFocused((f) => (f === "destination" ? null : f))}
            editable={!starting}
            maxLength={MAX_DESTINATION_LENGTH}
            clearButtonMode="while-editing"
            returnKeyType="go"
            style={[styles.input, focused === "destination" && styles.inputFocused]}
          />

          <View style={styles.quickRow}>
            {quickDestinations.map((preset) => {
              const selected = trimmed.toLowerCase() === preset.toLowerCase();
              return (
                <Pressable
                  key={preset}
                  accessibilityRole="button"
                  accessibilityLabel={preset}
                  accessibilityHint="Sets this as your destination."
                  accessibilityState={{ selected, disabled: starting }}
                  disabled={starting}
                  onPress={() => chooseDestination(preset)}
                  style={({ pressed }) => [
                    styles.quickChip,
                    selected && styles.quickChipSelected,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text
                    style={[styles.quickLabel, selected && styles.quickLabelSelected]}
                  >
                    {preset}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Said before setting off: starting works either way, so nothing
              else would tell them what this journey will not notice. */}
          {unsavedLabel !== null && !starting ? (
            <Notice
              tone="attention"
              message={`AURA doesn't know where "${unsavedLabel}" is yet, so it can't plan a route or notice a wrong turn.`}
              action={{
                label: `Set ${unsavedLabel} on the map`,
                onPress: () => setPickingLabel(unsavedLabel),
                hint: "Search for the address, or drop a pin.",
              }}
            />
          ) : null}
        </View>

        {error ? <ErrorNotice error={error} onDismiss={onDismissError} /> : null}

        <View style={styles.group}>
          <AccessibleButton
            label="Start monitored journey"
            onPress={() => onStart(destination)}
            busy={starting}
            busyLabel={startingStep ?? "Starting…"}
            disabled={trimmed.length === 0}
            accessibilityHint="Begins sharing your location with AURA."
          />

          {trimmed.length === 0 && !starting ? (
            <Text style={styles.startHint}>
              Type where you&apos;re going, or tap one above.
            </Text>
          ) : null}

          <VoiceButton
            listening={voice.listening}
            onPress={voice.listen}
            lastHeard={voice.lastHeard}
            hint="Say: take me to home."
          />
        </View>

        <PlacePanel
          place={place}
          canSave
          onSave={(label, radiusMeters) => savePlace(label, undefined, radiusMeters)}
          onPickOnMap={(label) => setPickingLabel(label)}
          onRemove={removePlace}
        />

        <PlacePickerModal
          visible={pickingLabel !== null}
          label={pickingLabel ?? ""}
          current={findPlace(place.saved, pickingLabel ?? "") ?? null}
          busy={place.busyLabel !== null}
          onCancel={() => setPickingLabel(null)}
          onConfirm={(latitude, longitude, radiusMeters) => {
            const label = pickingLabel;
            setPickingLabel(null);
            if (label) savePlace(label, { latitude, longitude }, radiusMeters);
          }}
        />

        <View style={styles.backend}>
          <Text accessibilityRole="header" style={styles.backendTitle}>
            Connection
          </Text>

          <Pressable
            accessibilityRole="button"
            // backendLabel already begins with "Backend", so prefixing it made
            // a screen reader say "Backend Backend connected".
            accessibilityLabel={`${backendLabel(backendState)}. ${getApiOrigin()}`}
            accessibilityHint="Opens the backend host setting."
            accessibilityState={{ expanded: showBackend }}
            onPress={() => setShowBackend((open) => !open)}
            style={({ pressed }) => [styles.backendSummary, pressed && styles.pressed]}
          >
            <View
              style={[styles.dot, { backgroundColor: backendColor(backendState) }]}
            />
            <View style={styles.backendText}>
              <Text style={styles.backendLabel}>{backendLabel(backendState)}</Text>
              <Text style={styles.backendOrigin} numberOfLines={1}>
                {getApiOrigin()}
              </Text>
            </View>
            <Text style={styles.backendToggle}>{showBackend ? "Hide" : "Change"}</Text>
          </Pressable>

          {/* The camera's hazard detection runs on a separate service, so it
              can be down while the backend is fine. Shown here rather than
              discovered when a frame fails. */}
          <View
            accessible
            accessibilityLabel={`${edgeLabel(edgeState)}. ${getEdgeOrigin()}`}
            style={styles.backendSummary}
          >
            <View style={[styles.dot, { backgroundColor: backendColor(edgeState) }]} />
            <View style={styles.backendText}>
              <Text style={styles.backendLabel}>{edgeLabel(edgeState)}</Text>
              <Text style={styles.backendOrigin} numberOfLines={1}>
                {getEdgeOrigin()}
              </Text>
            </View>
          </View>

          {unreachable || checking ? (
            <AccessibleButton
              label="Check again"
              variant="secondary"
              onPress={() => void probe()}
              busy={checking}
              busyLabel="Checking…"
              style={styles.compactButton}
              accessibilityHint="Tries both services again."
            />
          ) : null}

          {showBackend ? (
            <View style={styles.backendForm}>
              <Text style={styles.backendHint}>
                Over USB, leave this as localhost and run{" "}
                <Text style={styles.backendCode}>adb reverse</Text>. Over Wi-Fi the
                phone cannot see the laptop&apos;s localhost, so enter its LAN
                address. The camera&apos;s hazard node follows the same host on its
                own port.
              </Text>
              <TextInput
                accessibilityLabel="Backend host"
                accessibilityHint="Leave empty to find it automatically."
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="192.168.1.10:8000"
                placeholderTextColor={colors.textMuted}
                value={host}
                onChangeText={(next) => {
                  setHost(next);
                  setHostError(null);
                }}
                onSubmitEditing={() => applyHost(host)}
                onFocus={() => setFocused("host")}
                onBlur={() => setFocused((f) => (f === "host" ? null : f))}
                style={[
                  styles.input,
                  styles.hostInput,
                  focused === "host" && styles.inputFocused,
                  hostError !== null && styles.inputInvalid,
                ]}
              />
              {hostError ? (
                <Text accessibilityRole="alert" style={styles.hostError}>
                  {hostError}
                </Text>
              ) : null}
              <AccessibleButton
                label="Use this host"
                variant="secondary"
                onPress={() => applyHost(host)}
                disabled={checking}
                style={styles.compactButton}
              />
              {hasApiOriginOverride() ? (
                <AccessibleButton
                  label="Find it automatically"
                  variant="secondary"
                  onPress={() => applyHost("")}
                  disabled={checking}
                  style={styles.compactButton}
                  accessibilityHint="Forgets the host you typed."
                />
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function backendLabel(state: BackendState): string {
  switch (state) {
    case "reachable":
      return "Backend connected";
    case "unreachable":
      return "Backend unreachable";
    case "checking":
      return "Checking backend";
    default:
      return "Backend";
  }
}

function edgeLabel(state: BackendState): string {
  switch (state) {
    case "reachable":
      return "Hazard camera connected";
    case "unreachable":
      return "Hazard camera unreachable";
    case "checking":
      return "Checking hazard camera";
    default:
      return "Hazard camera";
  }
}

function backendColor(state: BackendState): string {
  switch (state) {
    case "reachable":
      return colors.statusSafe;
    case "unreachable":
      return colors.statusRisk;
    default:
      return colors.textMuted;
  }
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    padding: space.section,
    gap: space.section,
  },
  header: {
    gap: space.tight,
    paddingTop: space.default,
  },
  group: {
    gap: space.compact,
  },
  pressed: {
    opacity: 0.6,
  },
  wordmark: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.semibold,
    letterSpacing: 2,
  },
  title: {
    color: colors.text,
    fontSize: fontSize.pageTitle,
    fontWeight: fontWeight.semibold,
    lineHeight: 40,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: fontSize.body,
    lineHeight: 22,
  },
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: 1,
    color: colors.text,
    fontSize: fontSize.section,
    minHeight: touchTarget.comfortable,
    paddingHorizontal: space.default,
    paddingVertical: space.compact,
  },
  inputFocused: {
    borderColor: colors.text,
  },
  inputInvalid: {
    borderColor: colors.statusRisk,
  },
  quickRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.tight,
  },
  quickChip: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: touchTarget.min,
    paddingHorizontal: space.default,
  },
  quickChipSelected: {
    backgroundColor: colors.actionPrimary,
    borderColor: colors.actionPrimary,
  },
  quickLabel: {
    color: colors.text,
    fontSize: fontSize.body,
  },
  quickLabelSelected: {
    color: colors.onActionPrimary,
    fontWeight: fontWeight.medium,
  },
  startHint: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    textAlign: "center",
  },
  backend: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: space.tight,
    padding: space.default,
  },
  backendTitle: {
    color: colors.text,
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
  },
  backendSummary: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.compact,
    minHeight: touchTarget.min,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  backendText: {
    flex: 1,
  },
  backendLabel: {
    color: colors.text,
    fontSize: fontSize.body,
  },
  backendOrigin: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
  },
  backendToggle: {
    color: colors.statusInfo,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  backendForm: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: space.compact,
    marginTop: space.tight,
    paddingTop: space.compact,
  },
  backendHint: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    lineHeight: 19,
  },
  backendCode: {
    color: colors.text,
    fontWeight: fontWeight.medium,
  },
  hostInput: {
    fontSize: fontSize.body,
    minHeight: touchTarget.min + space.tight,
  },
  hostError: {
    color: colors.statusRisk,
    fontSize: fontSize.meta,
    lineHeight: 19,
  },
  compactButton: {
    minHeight: touchTarget.min + space.tight,
    paddingVertical: space.tight,
  },
});
