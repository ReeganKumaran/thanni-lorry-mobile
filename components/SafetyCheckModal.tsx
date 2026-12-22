import { useEffect, useRef, useState } from "react";
import {
  Modal,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
} from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { ErrorNotice } from "./ErrorNotice";
import { VoiceButton } from "./VoiceButton";
import { colors, fontSize, fontWeight, space } from "../constants/theme";
import type { MonitorError } from "../hooks/useJourneyMonitor";
import { useVoiceControl } from "../hooks/useVoiceControl";
import { alertFeedback } from "../services/haptics";
import { speakUrgent, stopSpeaking } from "../services/speech";
import type { CheckinResponse, PendingSafetyCheck } from "../types/api";

type PromptProps = {
  check: PendingSafetyCheck | null;
  /** The answer on its way to the backend, if any. */
  respondingWith: CheckinResponse | null;
  /** Why the last answer did not get through. */
  error: MonitorError | null;
  onRespond: (response: CheckinResponse) => void;
};

type Props = PromptProps & {
  visible: boolean;
};

/** Re-pulse until answered — this prompt must be impossible to miss. */
const PULSE_INTERVAL_MS = 4000;
const PULSE_PATTERN = [0, 500, 250, 500];

/** Spoken reminder once the window is nearly out. */
const SPOKEN_WARNING_AT_SECONDS = 10;

/**
 * Backend timestamps are UTC, but Python leaves the offset off a naive one and
 * JavaScript then reads it as local time — five and a half hours out in India,
 * which would open this prompt with the countdown already at zero.
 */
function parseServerTime(value: string): number {
  const trimmed = value.trim().replace(/(\.\d{3})\d+/, "$1");
  const hasZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  return Date.parse(hasZone ? trimmed : `${trimmed}Z`);
}

function remainingSeconds(
  check: PendingSafetyCheck | null,
  firstSeenAt: number,
): number | null {
  if (!check) return null;
  const sentAt = parseServerTime(check.sentAt);
  const startedAt = Number.isNaN(sentAt) ? firstSeenAt : sentAt;
  const left = Math.round(check.timeoutSeconds - (Date.now() - startedAt) / 1000);
  // A phone clock running behind the server's must not promise extra time.
  return Math.min(check.timeoutSeconds, Math.max(0, left));
}

/**
 * The most important interaction in the product (AURA_DESIGN.md section 12):
 * a focused takeover, two answers, no third option, and a plain-language reason.
 */
export function SafetyCheckModal({ visible, ...prompt }: Props) {
  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent={false}
      onRequestClose={() => {
        /* The traveller has to answer; back must not dismiss this. */
      }}
    >
      {/* Mounted only while asking, so the buzzing, the countdown and the
          microphone all stop with it. */}
      {visible ? <SafetyCheckPrompt {...prompt} /> : null}
    </Modal>
  );
}

function SafetyCheckPrompt({ check, respondingWith, error, onRespond }: PromptProps) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const warnedRef = useRef(false);
  const firstSeenAtRef = useRef(Date.now());

  const respond = (response: CheckinResponse) => {
    Vibration.cancel();
    onRespond(response);
  };

  const tapAnswer = (response: CheckinResponse) => {
    stopSpeaking();
    respond(response);
  };

  // The same two answers, spoken. This takeover covers the journey screen's
  // microphone at the one moment a traveller who cannot see it needs it most.
  const voice = useVoiceControl({
    onSafe: () => respond("SAFE"),
    onHelp: () => respond("HELP"),
    onlyAnswers: "First, are you safe? Say: I'm safe, or, I need help.",
  });

  // Read by the timers below. Buzzing or talking over the answer is a good way
  // to mishear it.
  const quietRef = useRef(false);
  quietRef.current = voice.listening || respondingWith !== null;

  useEffect(() => {
    // The buzz has to carry from a pocket, so the coarse Vibration pattern
    // stays; the haptic notification rides alongside it for in-hand clarity.
    const pulse = () => {
      if (quietRef.current) return;
      Vibration.vibrate(PULSE_PATTERN);
      alertFeedback();
    };
    pulse();
    const timer = setInterval(pulse, PULSE_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      Vibration.cancel();
    };
  }, []);

  useEffect(() => {
    if (check) firstSeenAtRef.current = Date.now();

    const tick = () => {
      const left = remainingSeconds(check, firstSeenAtRef.current);
      setSecondsLeft(left);
      if (
        left !== null &&
        left <= SPOKEN_WARNING_AT_SECONDS &&
        !warnedRef.current &&
        !quietRef.current
      ) {
        warnedRef.current = true;
        speakUrgent("Still there? Answer so I don't alert your contact.");
      }
    };

    tick();
    const countdown = setInterval(tick, 1000);
    return () => clearInterval(countdown);
  }, [check]);

  // The engine builds two strings. `prompt_message` is the plain-language one
  // ("You're 198 m away from your route and you've been stopped for 2
  // minutes"); `trigger_reason` is its own bookkeeping ("Multi-factor
  // deviation and inactivity detected."). The traveller must read the first.
  // CLAUDE.md rule 7 and AURA_DESIGN.md section 12 both say so, and this
  // preferred the wrong one — on the device the takeover said "Multi-factor
  // deviation and inactivity detected." with no explanation of what happened.
  // The heading already asks the question, so drop it from the body.
  const explanation =
    check?.message?.trim().replace(/^are you safe\?\s*/i, "").trim() || "";

  return (
    <SafeAreaView style={styles.screen}>
      {/* Scrolls rather than pushing the answers off the bottom when the text
          is long or the font is large. */}
      <ScrollView style={styles.promptScroll} contentContainerStyle={styles.prompt}>
        <Text accessibilityRole="header" style={styles.question}>
          Are you safe?
        </Text>

        <Text style={styles.reason}>
          {explanation || "Something about your journey looks unusual."}
        </Text>

        {secondsLeft !== null ? (
          <Text
            accessibilityLabel={
              secondsLeft > 0
                ? `${secondsLeft} seconds to answer before your trusted contact is notified`
                : "Time is up. You can still answer."
            }
            style={styles.countdown}
          >
            {secondsLeft > 0
              ? `${secondsLeft}s to answer`
              : "Time is up. You can still answer."}
          </Text>
        ) : null}
      </ScrollView>

      <View style={styles.actions}>
        {error ? <ErrorNotice error={error} /> : null}

        <AccessibleButton
          label="I'm safe"
          variant="safe"
          size="safety"
          busy={respondingWith === "SAFE"}
          busyLabel="Telling AURA…"
          disabled={respondingWith === "HELP"}
          onPress={() => tapAnswer("SAFE")}
          accessibilityHint="Tells AURA you are fine and continues monitoring."
        />
        {/* Never locked by the other answer: asking for help has to work even
            while "I'm safe" is still going out. */}
        <AccessibleButton
          label="I need help"
          variant="risk"
          size="safety"
          busy={respondingWith === "HELP"}
          busyLabel="Calling for help…"
          onPress={() => tapAnswer("HELP")}
          accessibilityHint="Notifies your trusted contact immediately."
        />
        <VoiceButton
          listening={voice.listening}
          onPress={voice.listen}
          lastHeard={voice.lastHeard}
          hint="Say: I'm safe, or, I need help."
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.surface,
    justifyContent: "space-between",
  },
  promptScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  prompt: {
    gap: space.default,
    paddingHorizontal: space.section,
    paddingTop: space.page,
  },
  question: {
    color: colors.text,
    fontSize: fontSize.display,
    fontWeight: fontWeight.semibold,
    lineHeight: 54,
  },
  reason: {
    color: colors.textSecondary,
    fontSize: fontSize.section,
    lineHeight: 30,
  },
  countdown: {
    /**
     * Full contrast, not amber.
     *
     * Amber is 4.48:1 on surface. Leaning on WCAG's large-text exception to
     * justify it needs the text to be 24px at regular weight or 18.66px at
     * bold, and the locked type scale stops at 600 — so 22px semibold qualifies
     * under neither reading. This is the number counting down to someone's
     * contact being phoned, on the most important screen in the product; it
     * gets 17.93:1 rather than an argument. The urgency is carried by the
     * repeating buzz, the spoken warning at ten seconds, and the words.
     */
    color: colors.text,
    fontSize: fontSize.section,
    fontWeight: fontWeight.semibold,
  },
  actions: {
    gap: space.compact,
    paddingBottom: space.section,
    paddingHorizontal: space.section,
    paddingTop: space.default,
  },
});
