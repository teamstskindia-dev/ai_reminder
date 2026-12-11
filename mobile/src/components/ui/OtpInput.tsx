import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Text } from './Text';

export interface OtpInputHandle {
  focus(): void;
}

export interface OtpInputProps {
  value: string;
  onChangeText: (value: string) => void;
  /** Called once when the last digit is entered (typed, pasted or autofilled). */
  onComplete?: (value: string) => void;
  length?: number;
  error?: string | null;
  /** Change this value to shake the boxes (e.g. after a wrong code). */
  shakeKey?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  accessibilityLabel?: string;
}

/**
 * One box per digit. A single transparent TextInput sits on top of the boxes, so typing, paste and SMS / email
 * one-time-code autofill all work as in a normal field; the boxes only draw its value.
 */
export const OtpInput = forwardRef<OtpInputHandle, OtpInputProps>(function OtpInput(
  { value, onChangeText, onComplete, length = 6, error, shakeKey = 0, disabled, autoFocus, accessibilityLabel },
  ref,
) {
  const theme = useTheme();
  const inputRef = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);
  const [shake] = useState(() => new Animated.Value(0));
  const [caret] = useState(() => new Animated.Value(1));

  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);

  useEffect(() => {
    if (!shakeKey) return;
    shake.setValue(0);
    Animated.sequence(
      [10, -10, 8, -8, 4, 0].map((toValue) =>
        Animated.timing(shake, { toValue, duration: 50, easing: Easing.linear, useNativeDriver: true }),
      ),
    ).start();
  }, [shakeKey, shake]);

  useEffect(() => {
    if (!focused) return undefined;
    const blink = Animated.loop(
      Animated.sequence([
        Animated.timing(caret, { toValue: 0, duration: 500, delay: 300, useNativeDriver: true }),
        Animated.timing(caret, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]),
    );
    blink.start();
    return () => {
      blink.stop();
      caret.setValue(1);
    };
  }, [focused, caret]);

  const handleChange = (raw: string) => {
    const next = raw.replace(/\D/g, '').slice(0, length);
    if (next === value) return;
    onChangeText(next);
    if (next.length === length && value.length < length) onComplete?.(next);
  };

  const activeIndex = Math.min(value.length, length - 1);

  return (
    <View style={styles.container}>
      <Animated.View style={[styles.row, { transform: [{ translateX: shake }] }]}>
        {Array.from({ length }, (_, i) => {
          const digit = value[i] ?? '';
          const isActive = focused && !disabled && i === activeIndex && value.length < length;
          const borderColor = error
            ? theme.colors.danger
            : isActive
              ? theme.colors.primary
              : digit
                ? theme.colors.borderStrong
                : theme.colors.border;
          return (
            <View
              key={i}
              style={[
                styles.box,
                {
                  borderColor,
                  borderWidth: isActive || error ? 2 : 1,
                  borderRadius: theme.radii.md,
                  backgroundColor: error ? theme.colors.dangerSoft : isActive ? theme.colors.primarySoft : theme.colors.surface,
                },
              ]}
            >
              {digit ? (
                <Text style={[styles.digit, { color: error ? theme.colors.danger : theme.colors.text }]}>{digit}</Text>
              ) : isActive ? (
                <Animated.View style={[styles.caret, { backgroundColor: theme.colors.primary, opacity: caret }]} />
              ) : null}
            </View>
          );
        })}
        <Pressable style={StyleSheet.absoluteFill} onPress={() => inputRef.current?.focus()} disabled={disabled}>
          <TextInput
            ref={inputRef}
            value={value}
            onChangeText={handleChange}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            maxLength={length}
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            autoFocus={autoFocus}
            editable={!disabled}
            caretHidden
            contextMenuHidden={false}
            accessibilityLabel={accessibilityLabel ?? `${length}-digit code`}
            style={styles.hiddenInput}
          />
        </Pressable>
      </Animated.View>
      {error ? (
        <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
  },
  box: {
    flex: 1,
    height: 56,
    maxWidth: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  digit: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    includeFontPadding: false,
  },
  caret: {
    width: 2,
    height: 24,
    borderRadius: 1,
  },
  // Not opacity 0: iOS skips autofill suggestions for fully transparent fields.
  hiddenInput: {
    ...StyleSheet.absoluteFill,
    color: 'transparent',
    opacity: 0.02,
    fontSize: 1,
  },
});
