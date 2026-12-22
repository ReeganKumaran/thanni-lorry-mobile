import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { MyLocationIcon } from "./MyLocationIcon";
import { Notice } from "./Notice";
import { OsmMap } from "./OsmMap";
import { PlaceSizeSelector } from "./PlaceSizeSelector";
import { TextField } from "./TextField";
import {
  colors,
  fontSize,
  fontWeight,
  radius,
  space,
  touchTarget,
} from "../constants/theme";
import { describePoint, searchPlaces } from "../services/api";
import { tapFeedback } from "../services/haptics";
import {
  getCurrentPosition,
  getPositionIfPermitted,
  requestLocationPermission,
} from "../services/location";
import { speak } from "../services/speech";
import { DEFAULT_PLACE_SIZE, metersForSize, sizeForMeters } from "../types/api";
import type { GeocodeResult, PlaceSizeKey } from "../types/api";

/** Used only when nothing better is known about where to open the map. */
const FALLBACK_CENTRE = { latitude: 13.0827, longitude: 80.2707 };

/** Lets a pin settle before asking what is under it. */
const LOOKUP_DELAY_MS = 400;

type Point = { latitude: number; longitude: number };

/** The pin's address: being looked up, known, or not something with a name. */
type AddressState =
  | { status: "loading" }
  | { status: "known"; label: string }
  | { status: "unknown" };

type Props = {
  visible: boolean;
  /** Which place is being set — "Home", "Office", "College". */
  label: string;
  /** The place as it is saved now, so changing it starts from where it is. */
  current?: (Point & { radius_meters: number }) | null;
  /** The traveller's position, when a journey already knows it. */
  position?: Point | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (latitude: number, longitude: number, radiusMeters: number) => void;
};

/**
 * Pick a place on the map.
 *
 * The tiles are OpenStreetMap — keyless, so rendering cannot fail for want of a
 * credential. Searching and describing a pin go through the backend, which is
 * where the geocoding credential lives and which may be backed by a different
 * provider entirely, so nothing here names one.
 *
 * The map is the instrument here, so it gets the screen: everything else is a
 * thin bar above or below it. Dropping a pin accurately needs room to pan and
 * zoom, and a map squeezed into a strip is unusable however correct it is.
 *
 * Search still leads for anyone who cannot aim at a pin — typing an address is
 * the accessible route, and the selection is always read back as an address.
 */
export function PlacePickerModal({
  visible,
  label,
  current = null,
  position = null,
  busy,
  onCancel,
  onConfirm,
}: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState<Point>(FALLBACK_CENTRE);
  const [address, setAddress] = useState<AddressState>({ status: "loading" });
  const [size, setSize] = useState<PlaceSizeKey>(DEFAULT_PLACE_SIZE);
  const [locating, setLocating] = useState(false);

  // Set by the traveller's first move, after which nothing else moves the pin.
  const movedRef = useRef(false);
  // The address of a chosen search result, which needs no looking up.
  const namedRef = useRef<{ pin: Point; label: string } | null>(null);
  // Read once per opening. The position changes with every GPS fix, and
  // following it put the pin back and wiped the search once a second.
  const openingRef = useRef({ current, position });
  openingRef.current = { current, position };

  useEffect(() => {
    if (!visible) return;
    const opening = openingRef.current;
    movedRef.current = false;
    namedRef.current = null;
    setPin(opening.current ?? opening.position ?? FALLBACK_CENTRE);
    setQuery("");
    setResults([]);
    setError(null);
    setSize(
      opening.current ? sizeForMeters(opening.current.radius_meters) : DEFAULT_PLACE_SIZE,
    );

    if (opening.current || opening.position) return;

    // Nothing to go on: open near the traveller if AURA may already look.
    let cancelled = false;
    void (async () => {
      const here = await getPositionIfPermitted();
      if (cancelled || !here || movedRef.current) return;
      setPin({ latitude: here.latitude, longitude: here.longitude });
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;

    if (namedRef.current?.pin === pin) {
      setAddress({ status: "known", label: namedRef.current.label });
      return;
    }

    // Cleared first. The old address stayed up while the new one was fetched,
    // so the pin was read out as somewhere it no longer was.
    setAddress({ status: "loading" });
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const described = await describePoint(pin.latitude, pin.longitude);
        if (cancelled) return;
        setAddress(
          described
            ? { status: "known", label: addressOf(described) }
            : { status: "unknown" },
        );
      })();
    }, LOOKUP_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, pin]);

  /** Show a problem and say it: the traveller may only have one of the two. */
  const fail = (message: string) => {
    setError(message);
    speak(message, "requested");
  };

  const movePin = (next: Point) => {
    movedRef.current = true;
    setPin(next);
  };

  const runSearch = async () => {
    if (query.trim().length < 3) {
      fail("Type at least three characters to search.");
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const found = await searchPlaces(query.trim(), pin);
      setResults(found);
      if (found.length === 0) fail("Nothing matched that. Try a different name.");
      else {
        // The results cover the map, which the keyboard would otherwise hide.
        Keyboard.dismiss();
        speak(
          found.length === 1 ? "1 place found." : `${found.length} places found.`,
          "requested",
        );
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setSearching(false);
    }
  };

  /** Jump the pin back to wherever the traveller actually is. */
  const useCurrentLocation = async () => {
    tapFeedback();
    setLocating(true);
    setError(null);
    try {
      const permission = await requestLocationPermission();
      if (!permission.granted) {
        fail(
          permission.blocked
            ? "Location is off for AURA. Turn it on in Settings, or search instead."
            : "AURA needs your location to do that. Search for the address instead.",
        );
        return;
      }
      const here = await getCurrentPosition();
      movePin({ latitude: here.latitude, longitude: here.longitude });
      setResults([]);
      speak("Moved to your current location.", "requested");
    } catch {
      fail("Couldn't get a GPS fix just now. Search for the address instead.");
    } finally {
      setLocating(false);
    }
  };

  const choose = (result: GeocodeResult) => {
    const chosen = { latitude: result.latitude, longitude: result.longitude };
    namedRef.current = { pin: chosen, label: addressOf(result) };
    movePin(chosen);
    setResults([]);
    setQuery("");
    speak(result.name, "requested");
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      {/* A modal covers the whole screen, notch included. */}
      <SafeAreaView style={styles.screen}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.flex}
        >
          {/* Header carries the title and the way out, so the bottom bar stays thin. */}
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
              Set {label}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              onPress={onCancel}
              style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
            >
              <Text style={styles.cancelLabel}>Cancel</Text>
            </Pressable>
          </View>

          <View style={styles.searchRow}>
            <TextField
              accessibilityLabel={`Search for the address of ${label}`}
              placeholder="Search an address"
              value={query}
              onChangeText={(next) => {
                setQuery(next);
                if (error) setError(null);
              }}
              clearButtonMode="while-editing"
              onSubmitEditing={() => void runSearch()}
              returnKeyType="search"
              autoCorrect={false}
              style={styles.input}
            />
            <AccessibleButton
              label="Search"
              variant="secondary"
              busy={searching}
              onPress={() => void runSearch()}
              style={styles.searchButton}
            />
          </View>

          {error ? (
            <Notice
              message={error}
              onDismiss={() => setError(null)}
              style={styles.error}
            />
          ) : null}

          {/* The map owns the screen; results take it over only while searching. */}
          <View style={styles.mapArea}>
            <OsmMap
              latitude={pin.latitude}
              longitude={pin.longitude}
              radiusMeters={metersForSize(size)}
              onPick={(lat, lng) => movePin({ latitude: lat, longitude: lng })}
            />

            {/* Sits clear of Leaflet's attribution strip along the bottom edge. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Move the pin to my current location"
              accessibilityState={{ busy: locating }}
              disabled={locating}
              onPress={() => void useCurrentLocation()}
              style={({ pressed }) => [styles.myLocation, pressed && styles.pressed]}
            >
              {locating ? (
                <ActivityIndicator size="small" color={colors.text} />
              ) : (
                <MyLocationIcon size={22} />
              )}
            </Pressable>

            {results.length > 0 ? (
              <ScrollView style={styles.results} keyboardShouldPersistTaps="handled">
                <View style={styles.resultsHeader}>
                  <Text accessibilityRole="header" style={styles.resultsTitle}>
                    {results.length === 1 ? "1 place found" : `${results.length} places found`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close the search results"
                    onPress={() => setResults([])}
                    style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
                  >
                    <Text style={styles.cancelLabel}>Close</Text>
                  </Pressable>
                </View>
                {results.map((result) => (
                  <Pressable
                    key={`${result.latitude},${result.longitude}`}
                    accessibilityRole="button"
                    accessibilityLabel={addressOf(result)}
                    onPress={() => choose(result)}
                    style={({ pressed }) => [
                      styles.result,
                      pressed && styles.resultPressed,
                    ]}
                  >
                    <Text style={styles.resultName}>{result.name}</Text>
                    <Text style={styles.resultAddress} numberOfLines={2}>
                      {addressOf(result)}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
          </View>

          <View style={styles.footer}>
            <PlaceSizeSelector value={size} onChange={setSize} disabled={busy} />

            <View
              accessible
              accessibilityLabel={`Selected: ${describeAddress(address)}`}
              style={styles.selection}
            >
              {address.status === "loading" ? (
                <ActivityIndicator size="small" color={colors.textSecondary} />
              ) : null}
              <Text style={styles.selectionAddress} numberOfLines={2}>
                {describeAddress(address)}
              </Text>
            </View>

            <AccessibleButton
              label={`Save as ${label}`}
              busy={busy}
              onPress={() => onConfirm(pin.latitude, pin.longitude, metersForSize(size))}
              accessibilityHint={`AURA stops checking in while you are at ${label}.`}
            />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

/**
 * An approximate point says so. Saving a guess as "Home" without telling the
 * traveller it was a guess is the same failure the planned route avoids by
 * reporting its provider.
 */
function addressOf(result: GeocodeResult): string {
  return result.approximate ? `${result.address} (approximate)` : result.address;
}

function describeAddress(address: AddressState): string {
  switch (address.status) {
    case "known":
      return address.label;
    case "unknown":
      return "No address found for this spot. You can still save it.";
    default:
      return "Looking up the address…";
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  pressed: {
    opacity: 0.6,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: space.default,
    paddingTop: space.default,
  },
  title: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.section,
    fontWeight: fontWeight.semibold,
  },
  cancel: {
    justifyContent: "center",
    minHeight: touchTarget.min,
    paddingHorizontal: space.tight,
  },
  cancelLabel: {
    color: colors.statusInfo,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  searchRow: {
    flexDirection: "row",
    gap: space.tight,
    paddingHorizontal: space.default,
    paddingVertical: space.tight,
  },
  input: {
    flex: 1,
  },
  searchButton: {
    minHeight: touchTarget.min,
    paddingHorizontal: space.compact,
  },
  error: {
    marginHorizontal: space.default,
  },
  mapArea: {
    flex: 1,
    marginHorizontal: space.default,
    marginVertical: space.tight,
  },
  myLocation: {
    position: "absolute",
    right: space.compact,
    // Clear of both Leaflet's attribution strip and the map's rounded corner.
    bottom: 38,
    alignItems: "center",
    justifyContent: "center",
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    // A 1px border on a solid surface, not a shadow (rule 4) — the same way
    // JourneyMap's recentre control sits over the tiles. Two map controls that
    // do the same job now look like each other.
    borderColor: colors.border,
    borderWidth: 1,
  },
  results: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  resultsHeader: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: space.default,
    paddingRight: space.tight,
  },
  resultsTitle: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
    fontWeight: fontWeight.medium,
  },
  resultPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  result: {
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    justifyContent: "center",
    minHeight: touchTarget.comfortable,
    paddingHorizontal: space.default,
    paddingVertical: space.compact,
  },
  resultName: {
    color: colors.text,
    fontSize: fontSize.body,
    fontWeight: fontWeight.medium,
  },
  resultAddress: {
    color: colors.textSecondary,
    fontSize: fontSize.meta,
  },
  footer: {
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: space.tight,
    paddingBottom: space.default,
    paddingHorizontal: space.default,
    paddingTop: space.compact,
  },
  selection: {
    alignItems: "center",
    flexDirection: "row",
    gap: space.tight,
    // Room for two lines, so the map does not resize as the address arrives.
    minHeight: 40,
  },
  selectionAddress: {
    color: colors.text,
    flex: 1,
    fontSize: fontSize.meta,
    lineHeight: 18,
  },
});
