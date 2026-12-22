/**
 * Client for the hazard detectors, reached through the backend at
 * `/api/v1/perception`.
 *
 * The phone is a camera and a speaker here, nothing more. It uploads a frame
 * and reads back three things: what the node saw, the sentence the node wants
 * said about it, and when to send the next frame. It does not classify, score
 * or decide (AURA_TRD.md section 5.1) — the node runs the models and the
 * backend fuses the result.
 *
 * Raw video goes no further than that machine: frames are turned into structured
 * domain events there, and only those events travel on (PRD section 13). "The
 * node" below is whatever runs the detectors — a separate process once, inside
 * `services/api` now — and the phone does not need to know which.
 */

import { getApiBaseUrl } from "./config";

/**
 * Longer than the API client's 8s: a frame carries a JPEG body and the node may
 * be running two detectors on one core. Still bounded, because a stalled upload
 * must not wedge the capture loop.
 */
const FRAME_TIMEOUT_MS = 15_000;

/** Matches `CadenceOut` in services/edge/schemas.py. */
export type EdgeCadence = {
  mode: string;
  target_fps: number;
  next_frame_after_ms: number;
  reason: string;
};

/**
 * Matches `HazardOut`. `recommendation` is the spoken sentence the node built
 * from its own taxonomy — see services/edge/hazards.py. The phone speaks it
 * verbatim rather than composing its own copy, which is what keeps the words
 * honest: the node maps RDD2022's D00/D10/D20 to `road_crack` and phrases it
 * "broken, uneven pavement", never "pothole". Writing that sentence here would
 * be a second place for it to drift out of step with what the model detects.
 */
export type EdgeHazard = {
  hazard_type: string;
  raw_label?: string | null;
  confidence: number;
  bbox: number[];
  distance_estimate: "immediate" | "near" | "far";
  lateral: "left" | "ahead" | "right";
  severity: "low" | "medium" | "high";
  recommendation?: string | null;
};

/**
 * Matches `DetectionOut`. Like `EdgeHazard`, `recommendation` is the node's own
 * sentence and is spoken verbatim — it is present only when the node classed
 * the detection as blocking, so its absence is the instruction to stay quiet.
 * A bus is worth interrupting someone for; a parked bench they are walking past
 * is not, and that judgement stays on the server.
 */
export type EdgeDetection = {
  label: string;
  confidence: number;
  bbox: number[];
  is_hazard: boolean;
  distance_estimate: "immediate" | "near" | "far";
  lateral?: "left" | "ahead" | "right";
  recommendation?: string | null;
};

export type EdgeForwardResult = {
  attempted: boolean;
  delivered: boolean;
  status_code?: number | null;
  error?: string | null;
};

/** The subset of `ProcessFrameResponse` the app actually reads. */
export type ProcessFrameResult = {
  /** False when the node declined to run models on this frame. */
  accepted: boolean;
  /** Rate-limited: the frame was NOT looked at. Not the same as "nothing found". */
  throttled: boolean;
  /** Perceptually identical to a recent frame, so no model ran. */
  duplicate: boolean;
  /** A model actually ran on this frame. */
  inspected?: boolean;
  /** Inspected, and nothing the node can recognise is in the way. */
  clear?: boolean;
  /** This frame bypassed the schedule because the traveller asked. */
  on_demand?: boolean;
  /**
   * One short sentence, written by the node, ready to speak as-is.
   *
   * The wording lives where the taxonomy lives so both clients say the same
   * thing — and so the negative stays honest: the node says "nothing I can
   * recognise is in your way", never "the path is clear", because it cannot
   * see kerbs, steps or open manholes.
   */
  summary?: string;
  sequence?: number | null;
  processing_ms: number;
  cadence?: EdgeCadence | null;
  hazards: EdgeHazard[];
  objects: EdgeDetection[];
  forwarded?: EdgeForwardResult | null;
};

/**
 * What actually happened to a frame, in the three ways that matter to someone
 * who cannot see the screen.
 *
 * "I looked and found nothing" and "I never looked" are completely different
 * answers, and collapsing them into silence is why hazard detection felt dead:
 * a stationary traveller is sampled once every five seconds and de-duplicated
 * after that, so aiming at a hazard produced nothing at all.
 */
export type FrameOutcome = "hazard" | "clear" | "unchanged" | "not-sampled";

export function outcomeOf(result: ProcessFrameResult): FrameOutcome {
  if (result.hazards && result.hazards.length > 0) return "hazard";
  // A blocking object counts too. `is_hazard` is the node's own verdict, so
  // reading it is not a judgement made on the phone (AURA_TRD.md section 5.1) —
  // but ignoring it was. Only the surface detector was consulted here, so a
  // frame carrying a bus and no cracked pavement came back "clear", which said
  // "nothing I can recognise is in your way" out loud to a traveller with a bus
  // in front of them, and let the "clear again" line fire while it was still
  // there. A detection with no `recommendation` is still not silence-worthy at
  // this level: it means the node had no sentence for it, not that the path is
  // clear, and only `announce` reads that far.
  if (result.objects && result.objects.some((object) => object.is_hazard)) {
    return "hazard";
  }
  if (result.throttled || !result.accepted) return "not-sampled";
  if (result.duplicate) return "unchanged";
  return "clear";
}

/**
 * What to say. The node's own sentence wins whenever it sent one — that is the
 * single place the wording is allowed to live. The fallbacks only cover an
 * older node that predates `summary`.
 */
export function spokenFor(result: ProcessFrameResult, outcome: FrameOutcome): string {
  const summary = result.summary?.trim();
  if (summary) return summary;
  switch (outcome) {
    case "clear":
      return "I checked. Nothing I can recognise is in your way.";
    case "unchanged":
      return "Nothing has changed since I last looked.";
    case "not-sampled":
      return "I couldn't look just then. Try again in a moment.";
    case "hazard":
      // Only reached when the node found something and sent neither a summary
      // nor a sentence for the detection itself. It says no more than
      // `is_hazard` already said, and it exists because silence in reply to
      // "what's in front of me?" is indistinguishable from a broken app.
      return "Something is in your way. I can't tell you what it is.";
  }
}

export class EdgeError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "EdgeError";
    this.status = status;
  }
}

export type FrameUpload = {
  /** `file://` URI from CameraView.takePictureAsync. */
  uri: string;
  journeyId: string;
  /** Raw GPS speed. An input to the node's cadence decision only. */
  speedMps: number;
  /** The state the backend last told us — echoed back, never decided here. */
  safetyState: string;
  sequence: number;
  width?: number | null;
  height?: number | null;
  /**
   * The traveller asked, rather than the schedule coming round.
   *
   * Bypasses the node's cadence limiter and its repeat-suppression window, so
   * stopping and aiming the phone always gets an answer. Standing still used
   * to be exactly when the node looked least.
   */
  scanNow?: boolean;
};

/**
 * Upload one frame for inference.
 *
 * `run_ocr` is left at the node's default: sign reading is part of what the
 * traveller needs and the node already rate-limits it.
 */
export async function processFrame(frame: FrameUpload): Promise<ProcessFrameResult> {
  const body = new FormData();
  // React Native's FormData takes this shape for a file part; the cast is the
  // usual one, as the DOM lib types the value as Blob | string.
  body.append("frame", {
    uri: frame.uri,
    name: `frame-${frame.sequence}.jpg`,
    type: "image/jpeg",
  } as unknown as Blob);
  body.append("journey_id", frame.journeyId);
  body.append("sequence", String(frame.sequence));
  body.append("speed_mps", String(frame.speedMps));
  body.append("safety_state", frame.safetyState);
  if (frame.width) body.append("width", String(frame.width));
  if (frame.height) body.append("height", String(frame.height));
  if (frame.scanNow) body.append("scan_now", "true");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FRAME_TIMEOUT_MS);

  try {
    const res = await fetch(`${getApiBaseUrl()}/perception/frame`, {
      method: "POST",
      body,
      signal: controller.signal,
      // Content-Type is deliberately unset: RN fills in the multipart boundary.
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      throw new EdgeError(await describeFailure(res), res.status);
    }
    return (await res.json()) as ProcessFrameResult;
  } catch (error) {
    if (error instanceof EdgeError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new EdgeError("The hazard check did not answer in time.", 0);
    }
    throw new EdgeError(`Can't reach AURA at ${getApiBaseUrl()}.`, 0);
  } finally {
    clearTimeout(timer);
  }
}

async function describeFailure(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string") return body.detail;
  } catch {
    // Non-JSON error body.
  }
  return `The hazard check failed with status ${res.status}.`;
}

/** Whether the hazard detectors are answering. Shown before a journey starts. */
export async function checkEdgeHealth(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${getApiBaseUrl()}/perception/health`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
