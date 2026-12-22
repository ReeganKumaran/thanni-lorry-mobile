import { useCallback, useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/**
 * Long enough for a screen reader to announce the prompt and the traveller to
 * act on it, short enough that a stray tap does not linger.
 */
const CONFIRM_WINDOW_MS = 6000;

export type ConfirmTap = {
  /** The action waiting for its second tap, if any. */
  armed: string | null;
  /** First tap arms `key` and announces `prompt`; the second one runs it. */
  tap: (key: string, prompt: string, run: () => void) => void;
};

/**
 * Asking once, as a second tap rather than a dialog.
 *
 * Ending a journey, forgetting a place and removing a contact all quietly take
 * protection away. A dialog would be its own thing to find and dismiss; the
 * second tap lands where the first one did.
 */
export function useConfirmTap(): ConfirmTap {
  const [armed, setArmed] = useState<string | null>(null);

  useEffect(() => {
    if (armed === null) return;
    const timer = setTimeout(() => setArmed(null), CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const tap = useCallback(
    (key: string, prompt: string, run: () => void) => {
      if (armed === key) {
        setArmed(null);
        run();
        return;
      }
      setArmed(key);
      // The label changes under the finger, which iOS does not read out.
      AccessibilityInfo.announceForAccessibility(prompt);
    },
    [armed],
  );

  return { armed, tap };
}
