import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { AccessibleButton } from "../components/AccessibleButton";
import { EmergencyContactPanel } from "../components/EmergencyContactPanel";
import { ErrorNotice } from "../components/ErrorNotice";
import { TextField } from "../components/TextField";
import { TravellerNamePanel } from "../components/TravellerNamePanel";
import { PlacePanel } from "../components/PlacePanel";
import { PlacePickerModal } from "../components/PlacePickerModal";
import { VoiceButton } from "../components/VoiceButton";
import { colors, fontSize, fontWeight, radius, space, touchTarget } from "../constants/theme";
import { checkHealth } from "../services/api";
import { checkEdgeHealth } from "../services/perception";
import {
  getApiOrigin,
  hasApiOriginOverride,
  isValidHost,
  setApiOrigin,
} from "../services/config";
import type { MonitorError, PlaceState } from "../hooks/useJourneyMonitor";
import { useVoiceControl } from "../hooks/useVoiceControl";
import { findPlace } from "../types/api";
import type { KnownPlace } from "../types/api";

type Props = {
  starting: boolean;
  /** What starting is waiting on, so the button can say so. */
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
  /** Has to be stable: the connection check depends on it. */
  refreshPlaces: () => Promise<void>;
};

/** Fallbacks until the traveller has saved any places of their own. */
const FALLBACK_DESTINATIONS = ["Home", "Work", "Station"];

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
  refreshPlaces,
}: Props) {
  const [pickingLabel, setPickingLabel] = useState<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);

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
  const [hostError, setHostError] = useState<string | null>(null);
  const [backendState, setBackendState] = useState<BackendState>("unknown");
  const [edgeState, setEdgeState] = useState<BackendState>("unknown");

  /** Kept through a retry, so the button does not vanish from under a finger. */
  const [troubled, setTroubled] = useState(false);
  const probeRef = useRef(0);
  // Set when places could not have loaded, so the next good answer fetches them.
  const missedPlacesRef = useRef(false);

  const probe = useCallback(async () => {
    probeRef.current += 1;
    const attempt = probeRef.current;
    setBackendState("checking");
    setEdgeState("checking");
    // Both, before a journey starts. The detectors used to be found missing only
    // when a frame failed mid-walk, which is the worst moment to learn the
    // host is wrong — and the traveller this is built for cannot see the
    // camera strip go quiet.
    const [api, edge] = await Promise.all([checkHealth(), checkEdgeHealth()]);
    // A slow answer from the host that was just replaced says nothing about
    // the one in use now.
    if (probeRef.current !== attempt) return;
    setBackendState(api ? "reachable" : "unreachable");
    setEdgeState(edge ? "reachable" : "unreachable");
    setTroubled(!api || !edge);
    if (!api) {
      missedPlacesRef.current = true;
    } else if (missedPlacesRef.current) {
      missedPlacesRef.current = false;
      void refreshPlaces();
    }
  }, [refreshPlaces]);

  useEffect(() => {
    void probe();
  }, [probe]);

  // An error lands beside the start button, which may be scrolled away, and it
  // is often the connection — so look again rather than leave a stale "connected".
  useEffect(() => {
    if (!error) return;
    scrollRef.current?.scrollTo({ y: 0, animated: true });
    void probe();
  }, [error, probe]);

  const connectTo = (next: string | null) => {
    setHost(setApiOrigin(next));
    setHostError(null);
    onDismissError();
    // Another backend keeps its own list of places.
    missedPlacesRef.current = true;
    void probe();
  };

  const applyHost = () => {
    if (!isValidHost(host)) {
      const line = "That isn't an address. Use one like 192.168.1.10:8200.";
      setHostError(line);
      AccessibilityInfo.announceForAccessibility(line);
      return;
    }
    connectTo(host);
  };

  const connection = summariseConnection(backendState, edgeState);
  const ready = destination.trim().length > 0;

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

        {/* One task, uninterrupted: say where you are going and start. Everything
            that is not that now sits below its own heading, so the screen reads
            as three decisions rather than eight stacked cards. */}
        <View style={styles.task}>
          <TextField
            size="large"
            accessibilityLabel="Destination"
            accessibilityHint="Type where you are travelling to."
            placeholder="Railway Station"
            editable={!starting}
            value={destination}
            onChangeText={(next) => {
              setDestination(next);
              if (error) onDismissError();
            }}
            onSubmitEditing={() => onStart(destination)}
            returnKeyType="go"
          />

          <View style={styles.quickRow}>
            {quickDestinations.map((preset) => {
              const selected =
                destination.trim().toLowerCase() === preset.toLowerCase();
              return (
                <Pressable
                  key={preset}
                  accessibilityRole="button"
                  accessibilityLabel={preset}
                  accessibilityState={{ selected, disabled: starting }}
                  disabled={starting}
                  onPress={() => {
                    setDestination(preset);
                    if (error) onDismissError();
                  }}
                  style={({ pressed }) => [
                    styles.quickChip,
                    selected && styles.quickChipSelected,
                    pressed && styles.quickChipPressed,
                  ]}
                >
                  <Text style={[styles.quickLabel, selected && styles.quickLabelSelected]}>
                    {preset}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {error ? (
            <ErrorNotice error={error} onDismiss={onDismissError} />
          ) : null}

          <AccessibleButton
            label="Start monitored journey"
            onPress={() => onStart(destination)}
            busy={starting}
            busyLabel={startingStep ?? "Starting…"}
            disabled={!ready}
            accessibilityHint="Begins sharing your location with AURA."
          />

          {!ready && !starting ? (
            <Text style={styles.startHint}>
              Type where you&apos;re going, or tap one above.
            </Text>
          ) : null}

          <VoiceButton
            listening={voice.listening}
            onPress={voice.listen}
            lastHeard={voice.lastHeard}
          />
        </View>

        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionLabel}>
            Before you go
          </Text>
          <TravellerNamePanel />
          <EmergencyContactPanel reachable={isReachable(backendState)} />
          <PlacePanel
            place={place}
            canSave
            onSave={(label, radiusMeters) => savePlace(label, undefined, radiusMeters)}
            onPickOnMap={(label) => setPickingLabel(label)}
            onRemove={removePlace}
          />
        </View>

        <PlacePickerModal
          visible={pickingLabel !== null}
          label={pickingLabel ?? ""}
          current={pickingLabel ? findPlace(place.saved, pickingLabel) : null}
          busy={place.busyLabel !== null}
          onCancel={() => setPickingLabel(null)}
          onConfirm={(latitude, longitude, radiusMeters) => {
            const label = pickingLabel;
            setPickingLabel(null);
            if (label) savePlace(label, { latitude, longitude }, radiusMeters);
          }}
        />

        {/* Last, and quiet. AURA_DESIGN.md section 39: setup plumbing is kept
            apart from the user-facing experience, and the production UI should
            never look like a simulator. One line states whether AURA can be
            reached — the thing the traveller actually needs before walking out
            — and the host addresses live behind it. */}
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionLabel}>
            Connection
          </Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={connection.label}
            accessibilityHint="Opens the backend host settings."
            accessibilityState={{ expanded: showBackend }}
            onPress={() => setShowBackend((open) => !open)}
            style={({ pressed }) => [styles.connectionRow, pressed && styles.rowPressed]}
          >
            {/* Hue on the dot, which is a graphic at a 3:1 floor. The label says
                it in words, so nothing depends on seeing the colour. */}
            <View style={[styles.dot, { backgroundColor: connection.color }]} />
            <Text style={styles.connectionLabel} numberOfLines={2}>
              {connection.label}
            </Text>
            <Text style={styles.rowAction}>{showBackend ? "Hide" : "Change"}</Text>
          </Pressable>

          {troubled ? (
            <AccessibleButton
              label="Check again"
              variant="secondary"
              onPress={() => void probe()}
              busy={backendState === "checking"}
              busyLabel="Checking…"
              accessibilityHint="Tries to reach AURA again."
            />
          ) : null}

          {showBackend ? (
            <View style={styles.backendForm}>
              <View style={styles.hostRow}>
                <Text style={styles.hostName}>AURA</Text>
                <Text style={styles.hostOrigin} numberOfLines={1}>
                  {getApiOrigin()}
                </Text>
              </View>

              <Text style={styles.backendHint}>
                Over USB, leave this as localhost and run{" "}
                <Text style={styles.backendCode}>adb reverse</Text>. Over Wi-Fi the
                phone cannot see the laptop&apos;s localhost, so enter its LAN
                address. The camera&apos;s hazard checks use the same address.
              </Text>
              <TextField
                accessibilityLabel="Backend host"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="192.168.1.10:8200"
                value={host}
                onChangeText={(next) => {
                  setHost(next);
                  setHostError(null);
                }}
                onSubmitEditing={applyHost}
              />
              {hostError ? (
                <Text accessibilityRole="alert" style={styles.hostError}>
                  {hostError}
                </Text>
              ) : null}
              <AccessibleButton
                label="Use this host"
                variant="secondary"
                onPress={applyHost}
                busy={backendState === "checking"}
                busyLabel="Checking…"
              />
              {hasApiOriginOverride() ? (
                <AccessibleButton
                  label="Find it automatically"
                  variant="secondary"
                  onPress={() => connectTo(null)}
                  accessibilityHint="Forgets this host and uses the default one."
                />
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function isReachable(state: BackendState): boolean | null {
  if (state === "reachable") return true;
  return state === "unreachable" ? false : null;
}

/**
 * Two services, one line.
 *
 * The API and the hazard node fail independently, and both used to get a row of
 * their own with its URL — two lines of deployment detail in the middle of the
 * traveller's screen. The node going down is still worth saying out loud, so it
 * survives here as the worst of the two states in plain language; the addresses
 * move behind the disclosure where whoever is wiring it up will look.
 */
function summariseConnection(
  api: BackendState,
  edge: BackendState,
): { label: string; color: string } {
  if (api === "checking" || edge === "checking") {
    return { label: "Checking the connection", color: colors.textMuted };
  }
  if (api === "unreachable") {
    return { label: "Can't reach AURA — it won't be watching your journey", color: colors.statusRisk };
  }
  if (api === "reachable" && edge === "unreachable") {
    return {
      label: "AURA connected · not watching for broken pavement",
      color: colors.statusAttention,
    };
  }
  if (api === "reachable") {
    return { label: "AURA connected", color: colors.statusSafe };
  }
  return { label: "Connection not checked yet", color: colors.textMuted };
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    padding: space.section,
    gap: space.large,
  },
  header: {
    gap: space.tight,
    paddingTop: space.large,
  },
  wordmark: {
    // Not textMuted: #8A8A84 on the background is 3.24:1, under AA for 13px.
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
  task: {
    gap: space.default,
  },
  /**
   * A 1px rule and a label, not a card. AURA_DESIGN.md section 40 asks whether
   * there are unnecessary cards, and wrapping an already-bordered panel in
   * another bordered box is the card-on-card depth rule 5 rules out.
   */
  section: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: space.compact,
    paddingTop: space.default,
  },
  sectionLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.semibold,
    letterSpacing: 0.8,
    textTransform: "uppercase",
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
    paddingHorizontal: space.compact,
  },
  quickChipSelected: {
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.text,
  },
  quickChipPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  quickLabel: {
    color: colors.textSecondary,
    fontSize: fontSize.body,
  },
  quickLabelSelected: {
    color: colors.text,
    fontWeight: fontWeight.medium,
  },
  startHint: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    marginTop: -space.tight,
    textAlign: "center",
  },
  connectionRow: {
    alignItems: "center",
    borderRadius: radius.sm,
    flexDirection: "row",
    gap: space.tight,
    minHeight: touchTarget.min,
  },
  rowPressed: {
    opacity: 0.6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  connectionLabel: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.meta,
  },
  rowAction: {
    color: colors.statusInfo,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.medium,
  },
  backendForm: {
    gap: space.compact,
  },
  hostRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.tight,
  },
  hostName: {
    color: colors.text,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.medium,
    width: 112,
  },
  hostOrigin: {
    color: colors.textSecondary,
    flex: 1,
    fontSize: fontSize.meta,
  },
  hostError: {
    color: colors.statusRisk,
    fontSize: fontSize.meta,
    lineHeight: 19,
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
});
