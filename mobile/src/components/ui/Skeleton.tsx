import { useEffect } from 'react';
import { Animated, StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

/**
 * One pulse for every skeleton on screen: a single native-driver loop runs while at least one skeleton is
 * mounted, so twenty placeholders cost the same as one and all breathe in sync. Skeletons render on the very
 * first frame (no delay) and disappear the moment data arrives, so they never make loading slower.
 */
const pulse = new Animated.Value(0.55);
let pulseLoop: Animated.CompositeAnimation | null = null;
let pulseUsers = 0;

function useSharedPulse() {
  useEffect(() => {
    pulseUsers += 1;
    if (!pulseLoop) {
      pulseLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 0.55, duration: 650, useNativeDriver: true }),
        ]),
      );
      pulseLoop.start();
    }
    return () => {
      pulseUsers -= 1;
      if (pulseUsers === 0 && pulseLoop) {
        pulseLoop.stop();
        pulseLoop = null;
      }
    };
  }, []);
  return pulse;
}

export interface SkeletonProps {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

export function Skeleton({ width = '100%', height = 14, radius, style }: SkeletonProps) {
  const theme = useTheme();
  const opacity = useSharedPulse();
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, borderRadius: radius ?? theme.radii.sm, backgroundColor: theme.colors.skeleton, opacity },
        style,
      ]}
    />
  );
}

/** A card-shaped placeholder with a title and a few lines. */
export function SkeletonCard({ lines = 2, style }: { lines?: number; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLabel="Loading"
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderRadius: theme.radii.lg, padding: theme.spacing.lg },
        theme.elevation.card,
        style,
      ]}
    >
      <Skeleton width="55%" height={16} />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={i === lines - 1 ? '40%' : '85%'} height={12} />
      ))}
    </View>
  );
}

export function SkeletonList({ count = 4, lines = 2, style }: { count?: number; lines?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityLabel="Loading" style={[styles.list, style]}>
      {Array.from({ length: count }, (_, i) => (
        <SkeletonCard key={i} lines={lines} />
      ))}
    </View>
  );
}

/** Paragraph placeholder: a few text lines, the last one shorter. */
export function SkeletonLines({ lines = 3, style }: { lines?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityLabel="Loading" style={[styles.lines, style]}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={i === lines - 1 ? '55%' : i % 2 ? '88%' : '100%'} height={12} />
      ))}
    </View>
  );
}

/** Simple row placeholder (title + caption) for plain lists such as sheets. */
export function SkeletonRows({ count = 4, style }: { count?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityLabel="Loading" style={[styles.rows, style]}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.row}>
          <Skeleton width={i % 2 ? '55%' : '70%'} height={14} />
          <Skeleton width={48} height={10} />
        </View>
      ))}
    </View>
  );
}

/** Chat placeholder: alternating user (right) and assistant (left) bubbles. */
export function SkeletonChat({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityLabel="Loading" style={[styles.chat, style]}>
      <Skeleton width="60%" height={44} radius={16} style={styles.right} />
      <Skeleton width="85%" height={96} radius={16} />
      <Skeleton width="45%" height={44} radius={16} style={styles.right} />
      <Skeleton width="75%" height={64} radius={16} />
    </View>
  );
}

/** "Loading more" placeholder for the bottom of a paginated list. */
export function SkeletonFooter({ lines = 1 }: { lines?: number }) {
  return <SkeletonCard lines={lines} style={styles.footer} />;
}

/** Whole-screen placeholder: a header block followed by cards (app start, generic screens). */
export function SkeletonScreen({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityLabel="Loading" style={[styles.screen, style]}>
      <Skeleton width="35%" height={12} />
      <Skeleton width="60%" height={26} />
      <Skeleton height={96} radius={16} style={styles.gapTop} />
      <SkeletonCard lines={2} />
      <SkeletonCard lines={2} />
      <SkeletonCard lines={1} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 10,
  },
  list: {
    gap: 12,
  },
  lines: {
    gap: 10,
  },
  rows: {
    gap: 18,
    paddingVertical: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  chat: {
    gap: 14,
    padding: 16,
  },
  right: {
    alignSelf: 'flex-end',
  },
  footer: {
    marginTop: 12,
  },
  screen: {
    gap: 14,
    padding: 20,
  },
  gapTop: {
    marginTop: 8,
  },
});
