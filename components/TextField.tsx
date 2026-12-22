import { forwardRef, useState } from "react";
import { StyleSheet, TextInput } from "react-native";
import type { TextInputProps } from "react-native";

import { border, colors, fontSize, radius, space, touchTarget } from "../constants/theme";

type Props = TextInputProps & {
  /** "large" is the destination: the one field the whole screen is about. */
  size?: "regular" | "large";
};

/** Every text input in the app: one look, and a visible edge while it has focus. */
export const TextField = forwardRef<TextInput, Props>(function TextField(
  { size = "regular", style, editable = true, onFocus, onBlur, ...input },
  ref,
) {
  const [focused, setFocused] = useState(false);

  return (
    <TextInput
      ref={ref}
      placeholderTextColor={colors.textSecondary}
      editable={editable}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={[
        styles.input,
        size === "large" && styles.large,
        focused && styles.focused,
        !editable && styles.locked,
        style,
      ]}
      {...input}
    />
  );
});

const styles = StyleSheet.create({
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: border.width,
    color: colors.text,
    fontSize: fontSize.body,
    minHeight: touchTarget.min,
    paddingHorizontal: space.compact,
    paddingVertical: space.tight,
  },
  large: {
    fontSize: fontSize.section,
    minHeight: touchTarget.comfortable,
    paddingHorizontal: space.default,
    paddingVertical: space.compact,
  },
  focused: {
    borderColor: colors.text,
  },
  locked: {
    backgroundColor: colors.surfaceMuted,
    color: colors.textSecondary,
  },
});
