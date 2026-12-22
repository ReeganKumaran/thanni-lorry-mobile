/**
 * Owns one monitored journey: creates it, streams GPS into the backend, and
 * keeps the traveller-facing safety state in sync.
 *
 * The app deliberately holds no safety logic of its own (AURA_TRD.md section
 * 5.1). Every state here is read back from the backend.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

import { DEFAULT_PLACE_SIZE, metersForSize } from "../types/api";
import type {
  NavigationInstruction,
  CheckinResponse,
  CheckinResult,
  Journey,
  KnownPlace,
  LocationUpdateBody,
  LocationUpdateResult,
  PendingSafetyCheck,
  RouteStatus,
  SafetyState,
} from "../types/api";
import {
  ApiError,
  completeJourney,
  createJourney,
  createPlace,
  deletePlace,
  fetchPendingSafetyCheck,
  getSafetyStatus,
  listPlaces,
  respondToCheckin,
} from "../services/api";
import {
  LocationStreamer,
  getCurrentPosition,
  isLocationSwitchedOn,
  requestLocationPermission,
} from "../services/location";
import { activatedFeedback, failedFeedback } from "../services/haptics";
import { EMERGENCY_NUMBER, presentSafetyState } from "../constants/safety";
import { journeyIdentity } from "../services/device";
import { speak, speakUrgent } from "../services/speech";

/** How often to ask the backend what it thinks the safety state is. */
const SAFETY_POLL_MS = 4000;

/** Between attempts to read the prompt behind a safety check. */
const PENDING_CHECK_RETRY_MS = 3000;

/**
 * Pauses before sending a call for help again. A dead spot on a street is
 * usually seconds long, and nobody asking for help should have to notice that
 * the first try failed.
 */
const HELP_RETRY_DELAYS_MS = [1000, 2500];

/**
 * How long tracking may be quiet before saying so. The screen shows both
 * immediately; these are for a traveller who is not looking at it, so they wait
 * out the short gaps every walk has.
 */
const OFFLINE_ALERT_MS = 15_000;
const NO_GPS_ALERT_MS = 30_000;

/** Before offering a warning again that lost the floor to a safety line. */
const OUTRANKED_RETRY_MS = 3000;

/** Readings refused in a row before it stops looking like one bad fix. */
const REJECTIONS_BEFORE_ALERT = 3;

/** [longitude, latitude] — the order the backend and both maps already use. */
export type RoutePoint = [number, number];

/**
 * The trail drawn on the map. Points closer together than this add nothing but
 * memory, and the cap keeps a long walk from growing without bound.
 */
const TRAIL_MIN_SPACING_METERS = 6;
const MAX_TRAIL_POINTS = 2000;

export type MonitorPhase = "idle" | "starting" | "active" | "error";

/** Something that went wrong, and the one thing that would help. */
export type MonitorError = {
  message: string;
  action?: "open-settings" | "call-emergency";
};

export type Telemetry = {
  routeStatus: RouteStatus;
  deviationMeters: number;
  etaDeltaSeconds: number;
  inactivitySeconds: number;
  /** Distance still to walk, computed by the backend against the planned route. */
  remainingMeters: number;
  /** Route completed, 0..1, already clamped by the backend. */
  progress: number;
};

/** One step of where the traveller has actually been. */
export type TrailPoint = {
  latitude: number;
  longitude: number;
  safetyState: SafetyState;
};

/**
 * Evidence that tracking is actually working.
 *
 * A monitoring app that has quietly stopped receiving fixes looks identical to
 * one that is working, so the journey screen shows this rather than implying it.
 */
export type FixState = {
  /** Epoch ms of the most recent GPS fix, null before the first. */
  lastFixAt: number | null;
  /** How many fixes this journey has produced. */
  count: number;
  /** Metres walked, summed along the trail. */
  distanceMeters: number;
  /** Epoch ms the journey started. */
  startedAt: number | null;
};

export type PlaceState = {
  /** Saved place the traveller is currently inside, if any. */
  current: string | null;
  /** True while inside one — AURA raises no safety checks. */
  paused: boolean;
  /** Every place saved so far. */
  saved: KnownPlace[];
  /** Label being saved or removed right now, null when nothing is. */
  busyLabel: string | null;
};

export type JourneyMonitor = {
  phase: MonitorPhase;
  /** What starting is waiting on, while `phase` is "starting". */
  startingStep: string | null;
  error: MonitorError | null;
  journey: Journey | null;
  safetyState: SafetyState;
  telemetry: Telemetry | null;
  lastReading: LocationUpdateBody | null;
  /** Actual route walked so far, for the map. */
  trail: TrailPoint[];
  /** Planned route, when the backend could work one out. */
  plannedRoute: RoutePoint[];
  /**
   * The next instruction, as the backend computed it. Displayed continuously;
   * spoken only when its `key` changes.
   */
  navigation: NavigationInstruction | null;
  /** False when there is no route, so deviation is not being watched. */
  routeMonitoring: boolean;
  /** Live proof that GPS is still arriving. */
  fix: FixState;
  pendingCheck: PendingSafetyCheck | null;
  place: PlaceState;
  /** Saves the given point, or the last GPS fix when no point is supplied. */
  savePlace: (
    label: string,
    coords?: { latitude: number; longitude: number },
    radiusMeters?: number,
  ) => Promise<void>;
  /** Forget a saved place, so AURA checks in there again. */
  removePlace: (place: KnownPlace) => Promise<void>;
  /** Ask again, for when the backend was out of reach the first time. */
  refreshPlaces: () => Promise<void>;
  /** False while readings are queueing because the backend is unreachable. */
  online: boolean;
  queuedReadings: number;
  /** The answer currently on its way to the backend, if any. */
  respondingWith: CheckinResponse | null;
  start: (destination: string) => Promise<void>;
  stop: () => Promise<void>;
  /**
   * Answer an outstanding check, or raise an SOS outright.
   *
   * `silent` suppresses the spoken confirmation for the covert panic gesture,
   * which exists precisely for when being heard is the danger. A haptic burst
   * takes its place so the traveller still knows it landed.
   */
  respond: (response: CheckinResponse, options?: { silent?: boolean }) => Promise<void>;
  dismissError: () => void;
};

function roughDistanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const metresPerDegree = 111_320;
  const dLat = (a.latitude - b.latitude) * metresPerDegree;
  const dLng =
    (a.longitude - b.longitude) *
    metresPerDegree *
    Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

/**
 * Destination resolution, route planning and the personal-label guards
 * ("Home" is not the town of Home, Washington) all moved to the backend —
 * `app/journey/planner.py`. The phone posts what the traveller typed and where
 * they are standing, and reads back a polyline.
 *
 * This is not a tidying exercise. The planned route is the line deviation is
 * measured against, so whoever chooses it decides what "off route" means, and
 * on this product a deviation wakes a trusted contact (AURA_TRD.md section 5.1).
 */

/**
 * Send an answer. A call for help is tried again when nothing answered; an
 * "I'm safe" is not, because the traveller is looking at the prompt and can.
 */
async function sendAnswer(
  journeyId: string,
  response: CheckinResponse,
  onRetry: () => void,
): Promise<CheckinResult> {
  const delays = response === "HELP" ? HELP_RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await respondToCheckin(journeyId, response);
      if (response === "HELP" && result.accepted === false) {
        throw new ApiError("AURA did not accept the call for help.", 409);
      }
      return result;
    } catch (err) {
      const retryable = !(err instanceof ApiError) || err.retryable;
      if (!retryable || attempt >= delays.length) throw err;
      onRetry();
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/**
 * Say a warning, waiting for the floor if a safety line has it. These are said
 * once, so being outranked must not be the end of them. Returns a cancel.
 */
function warnWhenFree(line: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    if (speak(line, "navigation", { repeat: true }) === "outranked") {
      timer = setTimeout(attempt, OUTRANKED_RETRY_MS);
    }
  };
  attempt();
  return () => clearTimeout(timer);
}

/** Clears a message that is over, but never the one offering to call for help. */
function keepEmergency(previous: MonitorError | null): MonitorError | null {
  return previous?.action === "call-emergency" ? previous : null;
}

export function useJourneyMonitor(): JourneyMonitor {
  const [phase, setPhase] = useState<MonitorPhase>("idle");
  const [startingStep, setStartingStep] = useState<string | null>(null);
  const [error, setError] = useState<MonitorError | null>(null);
  const [journey, setJourney] = useState<Journey | null>(null);
  const [safetyState, setSafetyState] = useState<SafetyState>("SAFE");
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [lastReading, setLastReading] = useState<LocationUpdateBody | null>(null);
  const [pendingCheck, setPendingCheck] = useState<PendingSafetyCheck | null>(null);
  const [online, setOnline] = useState(true);
  const [queuedReadings, setQueuedReadings] = useState(0);
  const [respondingWith, setRespondingWith] = useState<CheckinResponse | null>(null);
  const [atPlace, setAtPlace] = useState<string | null>(null);
  const [monitoringPaused, setMonitoringPaused] = useState(false);
  const [savedPlaces, setSavedPlaces] = useState<KnownPlace[]>([]);
  const [busyPlace, setBusyPlace] = useState<string | null>(null);
  const [trail, setTrail] = useState<TrailPoint[]>([]);
  const [plannedRoute, setPlannedRoute] = useState<RoutePoint[]>([]);
  const [navigation, setNavigation] = useState<NavigationInstruction | null>(null);
  const [routeMonitoring, setRouteMonitoring] = useState(false);
  const [lastFixAt, setLastFixAt] = useState<number | null>(null);
  const [fixCount, setFixCount] = useState(0);
  const [distanceMeters, setDistanceMeters] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const streamerRef = useRef<LocationStreamer>(new LocationStreamer());
  const journeyIdRef = useRef<string | null>(null);
  const safetyStateRef = useRef<SafetyState>("SAFE");
  /**
   * The instruction key last spoken aloud.
   *
   * The backend buckets this key by distance and keeps it stable across fixes
   * for the same instruction, so comparing it is what turns a 1 Hz GPS stream
   * into a handful of announcements. Speaking on every fix would be worse than
   * silence for a traveller who is relying on audio alone.
   */
  const spokenNavKeyRef = useRef<string | null>(null);
  const atPlaceRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  /** Set for the whole of `start`: a second tap must not open a second journey. */
  const startingRef = useRef(false);
  /** The answer in flight, readable before React has re-rendered. */
  const respondingRef = useRef<CheckinResponse | null>(null);
  /** Counts answers, so a slow one cannot overwrite the one that replaced it. */
  const answerRef = useRef(0);
  /** When the last answer was accepted. Anything asked before it is stale. */
  const answeredAtRef = useRef(0);
  const rejectionsRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    const streamer = streamerRef.current;
    return () => {
      mountedRef.current = false;
      void streamer.stop();
    };
  }, []);

  /**
   * Single funnel for failures. Text on a screen is no warning at all to
   * someone who cannot see it, and a journey that quietly failed to start is
   * the worst thing this app could keep to itself.
   */
  const fail = useCallback(
    (
      next: MonitorError,
      { urgent = false, silent = false }: { urgent?: boolean; silent?: boolean } = {},
    ) => {
      setError(next);
      if (silent) return;
      if (urgent) speakUrgent(next.message);
      else speak(next.message, "navigation", { repeat: true });
      AccessibilityInfo.announceForAccessibility(next.message);
    },
    [],
  );

  /**
   * Single funnel for safety state, whether it arrived on a location response
   * or a poll. Announces the change once, in plain language.
   */
  const applySafetyState = useCallback((next: SafetyState) => {
    if (safetyStateRef.current === next) return;
    safetyStateRef.current = next;
    setSafetyState(next);

    const presentation = presentSafetyState(next);
    if (next === "CHECKING") {
      speakUrgent(presentation.headline);
    } else {
      speak(`${presentation.headline} ${presentation.detail}`, "navigation");
    }
    // expo-speech is a separate pipeline from the screen reader — it can be
    // muted on its own, and it reaches nobody on a braille display. A change
    // of safety state is the one thing that must never be missed, so it goes
    // out on both channels.
    AccessibilityInfo.announceForAccessibility(presentation.headline);

    if (next !== "CHECKING") setPendingCheck(null);
  }, []);

  /**
   * Show every instruction; speak only the ones that are new.
   *
   * `navigation` priority sits below `safety` and `hazard` in the audio ladder
   * (AURA_DESIGN.md section 32), so a turn is never spoken over "Are you safe?"
   * or over a warning about the pavement.
   */
  const applyNavigation = useCallback((next: NavigationInstruction | null) => {
    setNavigation(next);
    if (!next) return;
    if (spokenNavKeyRef.current === next.key) return;

    const outcome = speak(next.text, "navigation");

    // Only retire the key once the traveller has actually had the words. A turn
    // that lost the floor to a safety check-in or a hazard callout must be
    // offered again on the next fix — marking it spoken regardless meant
    // "Turn left now." could be dropped silently and never repeated, which on
    // the audio-only path is the difference between a turn and a missed one.
    // "duplicate" counts as heard: those exact words went out moments ago.
    if (outcome === "outranked") return;
    spokenNavKeyRef.current = next.key;

    // expo-speech is a separate pipeline from the screen reader: it can be
    // muted on its own, and it reaches nobody on a braille display. Android
    // gets this from the banner's live region; iOS has no live-region
    // equivalent for a View, so the announcement is made explicitly there.
    if (Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibility(next.text);
    }
  }, []);

  const handleTelemetry = useCallback(
    (reading: LocationUpdateBody, result: LocationUpdateResult, sentAt: number) => {
      if (!mountedRef.current) return;
      setLastReading(reading);
      setTelemetry({
        routeStatus: result.route_status,
        deviationMeters: result.deviation_meters,
        etaDeltaSeconds: result.eta_delta_seconds,
        inactivitySeconds: result.inactivity_seconds,
        remainingMeters: result.remaining_meters,
        progress: result.progress,
      });
      applyNavigation(result.navigation ?? null);

      const place = result.at_place ?? null;
      if (atPlaceRef.current !== place) {
        atPlaceRef.current = place;
        setAtPlace(place);
        if (place) speak(`You're at ${place}. I'll stop checking in.`, "navigation");
        else speak("Monitoring your journey again.", "navigation");
      }
      setMonitoringPaused(result.monitoring_paused === true);

      // A reading that left before "I'm safe" was accepted still says CHECKING,
      // and would put the question straight back on screen.
      if (sentAt > answeredAtRef.current) applySafetyState(result.safety_state);
    },
    [applySafetyState, applyNavigation],
  );

  const start = useCallback(
    async (destination: string) => {
      if (startingRef.current || journeyIdRef.current) return;

      const trimmed = destination.trim();
      if (!trimmed) {
        fail({ message: "Tell AURA where you're heading first." });
        return;
      }

      const step = (line: string) => {
        if (!mountedRef.current) return;
        setStartingStep(line);
        AccessibilityInfo.announceForAccessibility(line);
      };

      startingRef.current = true;
      setPhase("starting");
      setError(null);
      let created: Journey | null = null;

      try {
        const permission = await requestLocationPermission();
        if (!permission.granted) {
          setPhase("error");
          fail(
            permission.blocked
              ? {
                  message:
                    "Location is turned off for AURA. Turn it on in Settings to be monitored.",
                  action: "open-settings",
                }
              : { message: "AURA needs your location to monitor this journey." },
            { urgent: true },
          );
          return;
        }
        if (!(await isLocationSwitchedOn())) {
          setPhase("error");
          fail(
            {
              message:
                "Location is switched off on this phone. Turn it on, then start again.",
            },
            { urgent: true },
          );
          return;
        }

        step("Finding where you are…");

        // Start the journey from where the traveller actually is, so route
        // deviation is measured against a real origin.
        let origin: LocationUpdateBody | null = null;
        try {
          origin = await getCurrentPosition();
        } catch {
          origin = null;
        }

        // The backend resolves the destination and plans the route. It knows the
        // traveller's saved places, holds the maps credential, and is the only
        // place allowed to decide what line "off route" is measured against.
        step("Planning your route…");
        created = await createJourney({
          destination_text: trimmed,
          ...(origin
            ? {
                origin: {
                  latitude: origin.latitude,
                  longitude: origin.longitude,
                  name: "Current location",
                },
              }
            : {}),
          // Identity for the trusted contact and operations consoles, so a row
          // reads "Sai · Pixel 8" rather than a journey id. Never safety input.
          ...(await journeyIdentity()),
        });

        // Whatever it managed to plan, read back rather than assumed.
        const route = (created.route?.geometry?.coordinates ?? []) as RoutePoint[];

        if (!mountedRef.current) {
          // Nobody is left to walk it, so do not leave it open on the console.
          void completeJourney(created.id).catch(() => undefined);
          return;
        }

        journeyIdRef.current = created.id;
        safetyStateRef.current = created.safety_state;
        setJourney(created);
        setSafetyState(created.safety_state);
        setTelemetry(null);
        setLastReading(origin);
        setPendingCheck(null);
        setTrail([]);
        setPlannedRoute(route);
        setRouteMonitoring(created.route_monitoring);
        setNavigation(null);
        spokenNavKeyRef.current = null;
        setQueuedReadings(0);
        setOnline(true);
        setLastFixAt(null);
        setFixCount(0);
        setDistanceMeters(0);
        setStartedAt(Date.now());
        atPlaceRef.current = null;
        setAtPlace(null);
        setMonitoringPaused(false);
        rejectionsRef.current = 0;
        // An answer still being retried belongs to the journey before this one,
        // and must not lock the SOS on it.
        answerRef.current += 1;
        respondingRef.current = null;
        setRespondingWith(null);
        answeredAtRef.current = 0;
        setPhase("active");

        await streamerRef.current.start(created.id, {
          onTelemetry: handleTelemetry,
          onReadingCaptured: (reading) => {
            if (!mountedRef.current) return;
            setLastReading(reading);
            setLastFixAt(Date.now());
            setFixCount((n) => n + 1);
            setTrail((previous) => {
              const last = previous[previous.length - 1];
              if (last && roughDistanceMeters(last, reading) < TRAIL_MIN_SPACING_METERS) {
                return previous;
              }
              if (last) {
                const step = roughDistanceMeters(last, reading);
                // Ignore obvious GPS jumps rather than inflating the total.
                if (step < 100) setDistanceMeters((d) => d + step);
              }
              const next = [
                ...previous,
                {
                  latitude: reading.latitude,
                  longitude: reading.longitude,
                  safetyState: safetyStateRef.current,
                },
              ];
              return next.length > MAX_TRAIL_POINTS
                ? next.slice(next.length - MAX_TRAIL_POINTS)
                : next;
            });
          },
          onConnectionChange: (isOnline) => {
            if (isOnline) rejectionsRef.current = 0;
            if (mountedRef.current) setOnline(isOnline);
          },
          onBufferChange: (count) => {
            if (mountedRef.current) setQueuedReadings(count);
          },
          onError: (err) => {
            // Unreachable is buffered and retried by the streamer, and the
            // badge carries it. Refused is different: the backend is there and
            // will not take this journey's readings, so nothing is watching.
            if (!mountedRef.current) return;
            if (!(err instanceof ApiError) || err.retryable) return;
            rejectionsRef.current += 1;
            if (rejectionsRef.current !== REJECTIONS_BEFORE_ALERT) return;
            fail(
              {
                message:
                  "AURA isn't accepting your location, so this journey isn't being monitored. End it and start again.",
              },
              { urgent: true },
            );
          },
        });

        // The screen can go away while the watcher is being attached.
        if (!mountedRef.current) {
          await streamerRef.current.stop();
          return;
        }

        // Say what was actually planned. "I couldn't find that place, so I'm
        // only watching for long stops" is a materially different promise from
        // "I'm monitoring your route", and the traveller is entitled to know
        // which one they are getting before they set off.
        speak(
          created.route_monitoring
            ? `Monitoring your journey to ${created.destination.name ?? trimmed}.`
            : created.planning_note ??
                `I couldn't plan a route to ${trimmed}. I'll still watch for long stops.`,
          "navigation",
        );
      } catch (err) {
        // A journey whose GPS never attached is not running, so it must neither
        // block the next attempt nor sit open on the operations board.
        journeyIdRef.current = null;
        if (created) void completeJourney(created.id).catch(() => undefined);
        await streamerRef.current.stop();
        if (!mountedRef.current) return;
        setJourney(null);
        setPhase("error");
        const reason = err instanceof Error ? err.message : "Something went wrong.";
        fail(
          { message: `Your journey hasn't started. ${reason}` },
          { urgent: true },
        );
      } finally {
        startingRef.current = false;
        if (mountedRef.current) setStartingStep(null);
      }
    },
    [fail, handleTelemetry],
  );

  const stop = useCallback(async () => {
    await streamerRef.current.stop();

    // Close the journey server-side. Without this a finished journey stays
    // ACTIVE forever: the phone simply goes quiet, which is indistinguishable
    // from a dead battery, so it sits on the operations board as a traveller
    // nobody can account for.
    //
    // Deliberately not awaited into the teardown path and never allowed to
    // throw — ending a journey must succeed on the phone even with no network.
    const endingJourneyId = journeyIdRef.current;
    if (endingJourneyId) {
      void completeJourney(endingJourneyId).catch(() => {
        // The backend times the journey out on its own; nothing to retry here.
      });
    }

    journeyIdRef.current = null;
    safetyStateRef.current = "SAFE";
    setPhase("idle");
    setJourney(null);
    setTelemetry(null);
    setLastReading(null);
    setPendingCheck(null);
    setSafetyState("SAFE");
    setQueuedReadings(0);
    atPlaceRef.current = null;
    setAtPlace(null);
    setMonitoringPaused(false);
    setTrail([]);
    setPlannedRoute([]);
    setNavigation(null);
    setRouteMonitoring(false);
    spokenNavKeyRef.current = null;
    setLastFixAt(null);
    setFixCount(0);
    setDistanceMeters(0);
    setStartedAt(null);
    setError(null);
  }, []);

  const respond = useCallback(
    async (response: CheckinResponse, options?: { silent?: boolean }) => {
      const journeyId = journeyIdRef.current;
      if (!journeyId) return;

      // Nothing replaces a call for help that is on its way. Help replaces
      // anything else, though: having just tapped "I'm safe" must not lock the
      // other button for as long as a slow connection takes.
      if (respondingRef.current === "HELP" || respondingRef.current === response) return;

      const silent = options?.silent === true;
      answerRef.current += 1;
      const answer = answerRef.current;
      respondingRef.current = response;
      setRespondingWith(response);
      setError(null);

      // The covert gesture must not announce itself: saying "I'm notifying your
      // trusted contact now" out loud is exactly the outcome it was built to
      // avoid. Haptics confirm it, or its failure, without being overheard.
      if (response === "HELP" && !silent) {
        speakUrgent("I'm here. I'm notifying your trusted contact now.");
      }

      try {
        const result = await sendAnswer(journeyId, response, () => {
          if (!silent) speakUrgent("No answer yet. I'm still trying.");
        });
        if (!mountedRef.current || answerRef.current !== answer) return;

        answeredAtRef.current = Date.now();
        // The journey may have been ended while this was on its way.
        if (journeyIdRef.current === journeyId) {
          setPendingCheck(null);
          safetyStateRef.current = result.new_safety_state;
          setSafetyState(result.new_safety_state);
        }

        if (silent) activatedFeedback();
        else if (response !== "HELP") {
          speakUrgent("Okay. I'll keep monitoring your journey.");
        } else if (result.new_safety_state === "ESCALATED") {
          speakUrgent(presentSafetyState("ESCALATED").headline);
        } else {
          speakUrgent("AURA has your call for help.");
        }
      } catch {
        if (!mountedRef.current || answerRef.current !== answer) return;
        failedFeedback();
        fail(
          response === "HELP"
            ? {
                message: `I couldn't reach AURA, so your contact may not have been told. Try again, or call ${EMERGENCY_NUMBER}.`,
                action: "call-emergency",
              }
            : {
                message:
                  "Your answer didn't reach AURA, so your contact may still be alerted. Try again.",
              },
          { urgent: true, silent },
        );
      } finally {
        if (answerRef.current === answer) {
          respondingRef.current = null;
          if (mountedRef.current) setRespondingWith(null);
        }
      }
    },
    [fail],
  );

  // Poll the backend for safety state. Location responses carry it too, but a
  // check-in can be raised by the agent between GPS fixes.
  useEffect(() => {
    if (phase !== "active") return;

    let cancelled = false;

    const poll = async () => {
      const journeyId = journeyIdRef.current;
      if (!journeyId) return;

      const askedAt = Date.now();
      try {
        const status = await getSafetyStatus(journeyId);
        if (cancelled || !mountedRef.current) return;
        if (askedAt > answeredAtRef.current) applySafetyState(status.safety_state);
        // The same instruction the last location response carried. Keyed, so
        // reading it again here cannot cause a repeat announcement — but a
        // dropped GPS response no longer costs the traveller their next turn.
        if (status.navigation !== undefined) applyNavigation(status.navigation ?? null);
      } catch {
        // The streamer already surfaces connectivity; nothing to add here.
      }
    };

    void poll();
    const timer = setInterval(poll, SAFETY_POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [phase, applySafetyState, applyNavigation]);

  // Pull the prompt text once a check-in is outstanding.
  useEffect(() => {
    if (safetyState !== "CHECKING" || pendingCheck !== null) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const journeyId = journeyIdRef.current;
    if (!journeyId) return;

    const load = async () => {
      try {
        const check = await fetchPendingSafetyCheck(journeyId);
        if (cancelled || !mountedRef.current) return;
        if (check) {
          setPendingCheck(check);
          speakUrgent(check.message);
          return;
        }
      } catch {
        // The modal renders a generic prompt meanwhile.
      }
      // Asked again: this carries both the reason and the countdown, and one
      // lost request used to leave the traveller without either.
      if (!cancelled) timer = setTimeout(() => void load(), PENDING_CHECK_RETRY_MS);
    };

    void load();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [safetyState, pendingCheck]);

  // Say when the backend has been out of reach for a while, and when it is back.
  const offlineAlertedRef = useRef(false);
  useEffect(() => {
    if (phase !== "active") {
      offlineAlertedRef.current = false;
      return;
    }
    if (online) {
      if (offlineAlertedRef.current) {
        offlineAlertedRef.current = false;
        speak("I'm back in touch with AURA.", "navigation", { repeat: true });
      }
      return;
    }
    let cancelWarning = () => {};
    const timer = setTimeout(() => {
      offlineAlertedRef.current = true;
      cancelWarning = warnWhenFree(
        "I've lost contact with AURA. I'm holding your latest updates until it's back.",
      );
    }, OFFLINE_ALERT_MS);
    return () => {
      clearTimeout(timer);
      cancelWarning();
    };
  }, [phase, online]);

  // The same for GPS. Every fix restarts the wait.
  const gpsAlertedRef = useRef(false);
  useEffect(() => {
    if (phase !== "active") {
      gpsAlertedRef.current = false;
      return;
    }
    if (gpsAlertedRef.current && lastFixAt !== null) {
      gpsAlertedRef.current = false;
      speak("GPS is back.", "navigation", { repeat: true });
    }
    let cancelWarning = () => {};
    const timer = setTimeout(() => {
      gpsAlertedRef.current = true;
      cancelWarning = warnWhenFree(
        "I'm not getting GPS, so I can't tell where you are right now.",
      );
    }, NO_GPS_ALERT_MS);
    return () => {
      clearTimeout(timer);
      cancelWarning();
    };
  }, [phase, lastFixAt]);

  const refreshPlaces = useCallback(async () => {
    try {
      const places = await listPlaces();
      if (mountedRef.current) setSavedPlaces(places);
    } catch {
      // Non-critical: the save buttons still work without the current list.
    }
  }, []);

  /** Save wherever the traveller is standing as Home, Office or College. */
  const savePlace = useCallback(
    async (
      label: string,
      coords?: { latitude: number; longitude: number },
      radiusMeters: number = metersForSize(DEFAULT_PLACE_SIZE),
    ) => {
      setBusyPlace(label);
      setError(keepEmergency);

      let point = coords ?? lastReading;
      if (!point) {
        // No journey running, so there is no GPS stream to borrow from.
        try {
          const permission = await requestLocationPermission();
          if (!permission.granted) {
            fail({
              message:
                "AURA needs your location to save this spot. Use \u201COn map\u201D instead.",
            });
            setBusyPlace(null);
            return;
          }
          point = await getCurrentPosition();
        } catch {
          if (!mountedRef.current) return;
          fail({ message: "Couldn't get a GPS fix. Use \u201COn map\u201D instead." });
          setBusyPlace(null);
          return;
        }
      }

      try {
        const saved = await createPlace(
          label,
          point.latitude,
          point.longitude,
          radiusMeters,
        );
        if (!mountedRef.current) return;
        // Shown straight away; the refresh below settles any difference.
        if (saved?.id) {
          setSavedPlaces((previous) => [
            ...previous.filter((p) => p.label.toLowerCase() !== label.toLowerCase()),
            saved,
          ]);
        }
        // Only claim to be there when the point came from the live GPS fix.
        if (!coords && phase === "active") {
          atPlaceRef.current = label;
          setAtPlace(label);
          setMonitoringPaused(true);
        }
        speak(
          coords
            ? `${label} saved. I won't check in while you're there.`
            : `Saved as ${label}. I won't check in while you're here.`,
          "navigation",
        );
        await refreshPlaces();
      } catch (err) {
        if (!mountedRef.current) return;
        const reason = err instanceof Error ? ` ${err.message}` : "";
        fail({ message: `Could not save ${label}.${reason}` });
      } finally {
        if (mountedRef.current) setBusyPlace(null);
      }
    },
    [fail, lastReading, refreshPlaces, phase],
  );

  /**
   * Forget a place. Checks are paused wherever a place covers, so one saved in
   * the wrong spot is a gap in monitoring that has to be removable.
   */
  const removePlace = useCallback(
    async (target: KnownPlace) => {
      setBusyPlace(target.label);
      setError(keepEmergency);
      try {
        await deletePlace(target.id);
        if (!mountedRef.current) return;
        setSavedPlaces((previous) => previous.filter((p) => p.id !== target.id));
        if (atPlaceRef.current === target.label) {
          atPlaceRef.current = null;
          setAtPlace(null);
          setMonitoringPaused(false);
        }
        speak(`${target.label} removed. I'll check in there again.`, "navigation", {
          repeat: true,
        });
        await refreshPlaces();
      } catch (err) {
        if (!mountedRef.current) return;
        const reason = err instanceof Error ? ` ${err.message}` : "";
        fail({ message: `Could not remove ${target.label}.${reason}` });
      } finally {
        if (mountedRef.current) setBusyPlace(null);
      }
    },
    [fail, refreshPlaces],
  );

  useEffect(() => {
    void refreshPlaces();
  }, [phase, refreshPlaces]);

  const dismissError = useCallback(() => setError(null), []);

  return {
    phase,
    startingStep,
    error,
    journey,
    safetyState,
    telemetry,
    lastReading,
    trail,
    plannedRoute,
    navigation,
    routeMonitoring,
    fix: { lastFixAt, count: fixCount, distanceMeters, startedAt },
    pendingCheck,
    place: {
      current: atPlace,
      paused: monitoringPaused,
      saved: savedPlaces,
      busyLabel: busyPlace,
    },
    savePlace,
    removePlace,
    refreshPlaces,
    online,
    queuedReadings,
    respondingWith,
    start,
    stop,
    respond,
    dismissError,
  };
}
