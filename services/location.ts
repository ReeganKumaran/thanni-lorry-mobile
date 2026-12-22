/**
 * GPS capture and streaming.
 *
 *   Expo Location -> normalize -> POST /locations -> Journey Engine
 *
 * Readings that fail to send are buffered and replayed in order, so a lift ride
 * or a dead-spot does not punch a hole in the journey trail. The backend treats
 * client timestamps as untrusted (AURA_TRD.md section 7), so a replayed reading
 * still carries the moment it was actually taken.
 */

import * as Location from "expo-location";

import type { LocationUpdateBody, LocationUpdateResult } from "../types/api";
import { ApiError, postLocation } from "./api";

/** Roughly 1 Hz, per AURA_TRD.md section 7. */
const UPDATE_INTERVAL_MS = 1000;

/** Cap the replay buffer so a long outage cannot grow memory without bound. */
const MAX_BUFFERED_READINGS = 60;

/**
 * How long to wait for a one-off fix. The platform call has no limit of its
 * own, so indoors it could leave "Start monitored journey" spinning for ever.
 */
const FIX_TIMEOUT_MS = 12_000;

/** A last known position this fresh and this tight can stand in for a fix. */
const LAST_KNOWN_MAX_AGE_MS = 60_000;
const LAST_KNOWN_ACCURACY_METERS = 100;

export type LocationStreamHandlers = {
  /** `sentAt` is when the request left, so an answer that is already out of date can be spotted. */
  onTelemetry?: (
    reading: LocationUpdateBody,
    result: LocationUpdateResult,
    sentAt: number,
  ) => void;
  onReadingCaptured?: (reading: LocationUpdateBody) => void;
  onError?: (error: Error) => void;
  onConnectionChange?: (online: boolean) => void;
  onBufferChange?: (pendingCount: number) => void;
};

export type PermissionOutcome = {
  granted: boolean;
  /** True when the user chose "don't ask again" and must visit Settings. */
  blocked: boolean;
};

/** False when location is switched off for the whole phone, not just for AURA. */
export async function isLocationSwitchedOn(): Promise<boolean> {
  try {
    return await Location.hasServicesEnabledAsync();
  } catch {
    // Unknown is not "off": let the fix itself decide.
    return true;
  }
}

export async function requestLocationPermission(): Promise<PermissionOutcome> {
  const { status, canAskAgain } = await Location.requestForegroundPermissionsAsync();
  return {
    granted: status === Location.PermissionStatus.GRANTED,
    blocked: status !== Location.PermissionStatus.GRANTED && !canAskAgain,
  };
}

export async function getCurrentPosition(): Promise<LocationUpdateBody> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("No GPS fix arrived in time.")),
          FIX_TIMEOUT_MS,
        );
      }),
    ]);
    return normalize(position);
  } catch (error) {
    const recent = await Location.getLastKnownPositionAsync({
      maxAge: LAST_KNOWN_MAX_AGE_MS,
      requiredAccuracy: LAST_KNOWN_ACCURACY_METERS,
    }).catch(() => null);
    if (recent) return normalize(recent);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Where the phone is, but only if AURA is already allowed to know. For opening
 * a map in the right city, which is not worth a permission dialog.
 */
export async function getPositionIfPermitted(): Promise<LocationUpdateBody | null> {
  try {
    const { granted } = await Location.getForegroundPermissionsAsync();
    if (!granted) return null;
    return await getCurrentPosition();
  } catch {
    return null;
  }
}

/**
 * Expo reports -1 for speed and heading when the fix cannot determine them, and
 * null for accuracy. The backend's inactivity engine reads speed directly, so an
 * unknown value has to become 0 rather than a negative.
 */
function normalize(position: Location.LocationObject): LocationUpdateBody {
  const { coords, timestamp } = position;
  return {
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracy: coords.accuracy != null && coords.accuracy > 0 ? coords.accuracy : 25,
    speed_mps: coords.speed != null && coords.speed > 0 ? coords.speed : 0,
    heading: coords.heading != null && coords.heading >= 0 ? coords.heading : 0,
    client_timestamp: new Date(timestamp).toISOString(),
  };
}

export class LocationStreamer {
  private subscription: Location.LocationSubscription | null = null;
  private journeyId: string | null = null;
  private handlers: LocationStreamHandlers = {};
  private buffer: LocationUpdateBody[] = [];
  private online = true;
  private sending = false;

  get isRunning(): boolean {
    return this.subscription !== null;
  }

  async start(journeyId: string, handlers: LocationStreamHandlers = {}): Promise<void> {
    await this.stop();

    this.journeyId = journeyId;
    this.handlers = handlers;
    this.buffer = [];
    this.online = true;

    this.subscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        timeInterval: UPDATE_INTERVAL_MS,
        distanceInterval: 0,
      },
      (position) => {
        const reading = normalize(position);
        this.handlers.onReadingCaptured?.(reading);
        this.enqueue(reading);
        void this.flush();
      },
    );
  }

  async stop(): Promise<void> {
    const subscription = this.subscription;
    this.subscription = null;
    this.journeyId = null;
    this.buffer = [];
    try {
      subscription?.remove();
    } catch {
      // Already gone, or the platform refused. Either way nothing more is sent,
      // and "End" must not fail because of it.
    }
  }

  private enqueue(reading: LocationUpdateBody): void {
    this.buffer.push(reading);
    if (this.buffer.length > MAX_BUFFERED_READINGS) {
      // Drop the oldest: a fresh position matters more than a stale one.
      this.buffer.splice(0, this.buffer.length - MAX_BUFFERED_READINGS);
    }
    this.handlers.onBufferChange?.(this.buffer.length);
  }

  /** Send buffered readings oldest-first; one flush at a time. */
  private async flush(): Promise<void> {
    if (this.sending || !this.journeyId) return;
    this.sending = true;

    try {
      while (this.buffer.length > 0) {
        const journeyId: string | null = this.journeyId;
        if (!journeyId) break;

        const reading = this.buffer[0];
        const sentAt = Date.now();
        let result: LocationUpdateResult;

        try {
          result = await postLocation(journeyId, reading);
        } catch (error) {
          // The journey ended (or another began) while this was in the air:
          // its outcome says nothing about the one running now.
          if (this.journeyId !== journeyId) continue;
          this.setOnline(false);
          if (error instanceof ApiError && !error.retryable) {
            // The backend rejected this reading outright; replaying it will not
            // help, so drop it and surface the reason.
            this.settle(reading);
          }
          this.handlers.onError?.(error as Error);
          return;
        }

        if (this.journeyId !== journeyId) continue;

        this.settle(reading);
        this.setOnline(true);

        // Only the newest reading reflects where the traveller is now.
        if (this.buffer.length === 0) {
          this.handlers.onTelemetry?.(reading, result, sentAt);
        }
      }
    } finally {
      this.sending = false;
    }
  }

  /**
   * Take a finished reading off the queue. Not a blind `shift()`: a full buffer
   * drops its oldest entry while that same entry is being sent, and shifting
   * again then threw away a reading that had never gone out.
   */
  private settle(reading: LocationUpdateBody): void {
    if (this.buffer[0] === reading) this.buffer.shift();
    this.handlers.onBufferChange?.(this.buffer.length);
  }

  private setOnline(next: boolean): void {
    if (this.online === next) return;
    this.online = next;
    this.handlers.onConnectionChange?.(next);
  }
}
