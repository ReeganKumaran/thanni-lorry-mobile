import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, StyleSheet, Text, TextInput, View } from "react-native";

import { AccessibleButton } from "./AccessibleButton";
import { Notice } from "./Notice";
import { TextField } from "./TextField";
import { colors, fontSize, fontWeight, radius, space } from "../constants/theme";
import { useConfirmTap } from "../hooks/useConfirmTap";
import {
  ApiError,
  deleteTrustedContact,
  getTrustedContactStatus,
  saveTrustedContact,
} from "../services/api";
import type { TrustedContactStatus } from "../services/api";

type Props = {
  /** Whether the backend is answering, or null while that is being checked. */
  reachable: boolean | null;
};

type Loaded =
  | { state: "loading" }
  | { state: "unknown" }
  | { state: "known"; status: TrustedContactStatus };

/** One sentence, used for both the screen and the screen reader. */
function contactWarning(usingFallback: boolean): string {
  return usingFallback
    ? "AURA would call a number set on the server, not one you chose. Add your own so the right person is reached."
    : "AURA has nobody to call. If you ask for help, an alert is raised but no one is phoned.";
}

/**
 * Why a change did not go through.
 *
 * Only a refusal is about the number. Blaming it for a dropped connection sent
 * the traveller back to retype a number that was right the first time.
 */
function describeFailure(err: unknown, action: "save" | "remove"): string {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 0) {
    return action === "save"
      ? "Couldn't reach AURA, so this contact isn't saved yet. Try again."
      : "Couldn't reach AURA, so this contact hasn't been removed. Try again.";
  }
  if (action === "save" && (status === 400 || status === 422)) {
    return "That number was not accepted. Use the country code, like +91 98765 43210.";
  }
  return action === "save"
    ? "AURA couldn't save this contact. Try again."
    : "AURA couldn't remove this contact. Try again.";
}

/**
 * Who AURA calls when it escalates.
 *
 * This used to be a server environment variable, which meant the traveller
 * could not see it, change it, or find out whether anybody would be reached at
 * all. For a safety product that is the wrong place for it: the number belongs
 * to the person, not the deployment.
 *
 * The panel always states the current situation in words rather than only
 * showing a filled or empty field, because "AURA has nobody to call" has to be
 * learnable before a journey, not after a failed escalation. "I couldn't check"
 * is its own answer: reporting that as "nobody" told someone with a contact
 * saved that they had none.
 */
export function EmergencyContactPanel({ reachable }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const phoneRef = useRef<TextInput>(null);
  const requestRef = useRef(0);
  const confirm = useConfirmTap();

  const refresh = useCallback(async () => {
    requestRef.current += 1;
    const request = requestRef.current;
    let next: Loaded;
    try {
      next = { state: "known", status: await getTrustedContactStatus() };
    } catch {
      // Not an error worth shouting about here; the connection line below
      // already says the backend is unreachable.
      next = { state: "unknown" };
    }
    // An answer from before the last save must not undo it on screen.
    if (requestRef.current === request) setLoaded(next);
  }, []);

  useEffect(() => {
    if (reachable === null) return;
    if (reachable) void refresh();
    else setLoaded({ state: "unknown" });
  }, [refresh, reachable]);

  function fail(line: string) {
    setError(line);
    AccessibilityInfo.announceForAccessibility(line);
  }

  function succeed(line: string) {
    setOutcome(line);
    AccessibilityInfo.announceForAccessibility(line);
  }

  function edit(next: { name?: string; phone?: string }) {
    if (next.name !== undefined) setName(next.name);
    if (next.phone !== undefined) setPhone(next.phone);
    setError(null);
    setOutcome(null);
  }

  async function save() {
    if (busy) return;
    setError(null);
    setOutcome(null);
    if (!name.trim()) {
      fail("Give them a name, so AURA can say who it called.");
      return;
    }
    if (!phone.trim()) {
      fail("Add their phone number, with the country code.");
      return;
    }
    setBusy("save");
    try {
      await saveTrustedContact(name.trim(), phone.trim());
      succeed(`AURA will call ${name.trim()} if you need help.`);
      setEditing(false);
      setName("");
      setPhone("");
      await refresh();
    } catch (err) {
      // The server is the authority on what a valid number is.
      fail(describeFailure(err, "save"));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("remove");
    setError(null);
    setOutcome(null);
    try {
      await deleteTrustedContact();
      succeed("Contact removed.");
      await refresh();
    } catch (err) {
      fail(describeFailure(err, "remove"));
    } finally {
      setBusy(null);
    }
  }

  const status = loaded.state === "known" ? loaded.status : null;
  const hasContact = status?.configured === true && status.source === "traveller";
  const usingFallback = status?.configured === true && status.source === "environment";
  const confirmingRemove = confirm.armed === "remove";

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        Who should AURA call?
      </Text>

      {loaded.state === "loading" ? (
        <Text style={styles.quiet}>Checking who AURA would call…</Text>
      ) : loaded.state === "unknown" ? (
        <Text style={styles.quiet}>
          AURA can&apos;t be reached, so it can&apos;t say who it would call. This
          fills in once it&apos;s connected.
        </Text>
      ) : hasContact ? (
        <Text style={styles.summary}>
          {[status?.name, status?.phone_redacted].filter(Boolean).join(" · ")}
        </Text>
      ) : (
        /* The marker carries the warning, not the colour: statusAttention is
           4.48:1 on surface, under the AA floor for 16px text. Amber on the
           shape, full contrast on the words.

           The label is spelled out because `accessible` merges the children, and
           without it a screen reader reads the decorative ▲ as "up-pointing
           triangle" before the sentence. Same reason NavigationBanner hides its
           arrow: the glyph is for the eye, the sentence is the message. */
        <View accessible accessibilityLabel={contactWarning(usingFallback)} style={styles.warningRow}>
          <Text style={styles.warningMarker}>▲</Text>
          <Text style={styles.warning}>{contactWarning(usingFallback)}</Text>
        </View>
      )}

      {outcome ? <Text style={styles.hint}>{outcome}</Text> : null}
      {error ? <Notice message={error} onDismiss={() => setError(null)} /> : null}

      {loaded.state !== "known" ? null : editing || !hasContact ? (
        <View style={styles.form}>
          <TextField
            style={styles.input}
            value={name}
            onChangeText={(next) => edit({ name: next })}
            onSubmitEditing={() => phoneRef.current?.focus()}
            blurOnSubmit={false}
            editable={busy === null}
            placeholder="Their name"
            accessibilityLabel="Contact name"
            autoCapitalize="words"
            returnKeyType="next"
          />
          <TextField
            ref={phoneRef}
            style={styles.input}
            value={phone}
            onChangeText={(next) => edit({ phone: next })}
            onSubmitEditing={() => void save()}
            editable={busy === null}
            placeholder="+91 98765 43210"
            keyboardType="phone-pad"
            accessibilityLabel="Contact phone number, with country code"
            accessibilityHint="Start with a plus and the country code"
          />
          <Text style={styles.hint}>
            Include the country code. AURA never shows the full number again.
          </Text>
          <AccessibleButton
            label={hasContact ? "Save new contact" : "Save contact"}
            onPress={() => void save()}
            busy={busy === "save"}
            busyLabel="Saving…"
          />
          {hasContact ? (
            <AccessibleButton
              label="Cancel"
              variant="secondary"
              disabled={busy !== null}
              onPress={() => {
                setEditing(false);
                setError(null);
              }}
            />
          ) : null}
        </View>
      ) : (
        <View style={styles.form}>
          <AccessibleButton
            label="Change contact"
            variant="secondary"
            disabled={busy !== null}
            onPress={() => {
              setEditing(true);
              edit({ name: status?.name ?? "", phone: "" });
            }}
          />
          <AccessibleButton
            label={confirmingRemove ? "Tap again to remove" : "Remove contact"}
            variant="secondary"
            onPress={() =>
              confirm.tap(
                "remove",
                "Tap again to remove. AURA will have nobody to call.",
                () => void remove(),
              )
            }
            busy={busy === "remove"}
            busyLabel="Removing…"
            accessibilityHint="AURA will have nobody to call"
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.default,
    gap: space.tight,
  },
  title: {
    fontSize: fontSize.cardTitle,
    fontWeight: fontWeight.semibold,
    color: colors.text,
  },
  summary: {
    fontSize: fontSize.body,
    color: colors.text,
  },
  quiet: {
    fontSize: fontSize.body,
    color: colors.textSecondary,
    lineHeight: 22,
  },
  warningRow: {
    flexDirection: "row",
    gap: space.tight,
  },
  warningMarker: {
    color: colors.statusAttention,
    fontSize: fontSize.meta,
    lineHeight: 22,
  },
  warning: {
    flex: 1,
    fontSize: fontSize.body,
    color: colors.text,
    lineHeight: 22,
  },
  form: {
    gap: space.tight,
    marginTop: space.tight,
  },
  input: {
    backgroundColor: colors.background,
  },
  hint: {
    fontSize: fontSize.meta,
    color: colors.textSecondary,
    lineHeight: 19,
  },
});
