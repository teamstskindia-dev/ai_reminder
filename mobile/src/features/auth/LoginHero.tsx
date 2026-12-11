import { Bell, CalendarCheck, Sparkles, Video } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Logo } from '@/components/brand/Logo';
import { Text } from '@/components/ui/Text';
import { mix, withAlpha } from '@/theme/color';
import { useTheme } from '@/theme/ThemeProvider';

/** Gently bobs its child up and down; still when the system asks for reduced motion. */
function Float({ children, delay = 0, distance = 6, style }: { children: ReactNode; delay?: number; distance?: number; style?: StyleProp<ViewStyle> }) {
  const [t] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => active && setReduceMotion(v))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) return undefined;
    const ease = Easing.inOut(Easing.sin);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(t, { toValue: 1, duration: 2600, delay, easing: ease, useNativeDriver: true }),
        Animated.timing(t, { toValue: 0, duration: 2600, easing: ease, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [t, delay, reduceMotion]);

  const translateY = t.interpolate({ inputRange: [0, 1], outputRange: [0, -distance] });
  return <Animated.View style={[style, { transform: [{ translateY }] }]}>{children}</Animated.View>;
}

const WAVE = [6, 12, 18, 10, 16, 8, 14, 20, 11, 7, 15, 9];

/**
 * Decorative login illustration drawn in code (no image to download): the app icon on a brand gradient,
 * with floating cards for what the app does: records meetings, writes AI summaries, reminds and syncs.
 */
export function LoginHero() {
  const theme = useTheme();
  const { colors, radii } = theme;
  const from = colors.primary;
  const to = mix(colors.primary, theme.isDark ? '#000000' : '#FF6FB5', theme.isDark ? 0.35 : 0.35);
  const card = [styles.card, theme.elevation.raised, { backgroundColor: colors.surface, borderRadius: radii.lg }];

  return (
    <View
      style={[styles.hero, { borderRadius: radii.xl }]}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg style={StyleSheet.absoluteFill} preserveAspectRatio="xMidYMid slice" viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={from} />
            <Stop offset="1" stopColor={to} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#bg)" />
        {/* soft glows and orbit rings around the centre */}
        <Circle cx="88" cy="8" r="30" fill="#FFFFFF" opacity={0.08} />
        <Circle cx="6" cy="96" r="26" fill="#FFFFFF" opacity={0.06} />
        <Circle cx="50" cy="52" r="20" fill="none" stroke="#FFFFFF" strokeOpacity={0.22} strokeWidth={0.35} />
        <Circle cx="50" cy="52" r="31" fill="none" stroke="#FFFFFF" strokeOpacity={0.14} strokeWidth={0.35} />
        <Circle cx="50" cy="52" r="43" fill="none" stroke="#FFFFFF" strokeOpacity={0.08} strokeWidth={0.35} />
        <Circle cx="69" cy="37" r="1.1" fill="#FFFFFF" opacity={0.7} />
        <Circle cx="27" cy="68" r="0.9" fill="#FFFFFF" opacity={0.6} />
        <Circle cx="80" cy="64" r="0.7" fill="#FFFFFF" opacity={0.5} />
      </Svg>

      {/* centre: app icon */}
      <View style={styles.center} pointerEvents="none">
        <View style={[styles.iconHalo, { backgroundColor: withAlpha('#FFFFFF', 0.18) }]}>
          <View style={[styles.iconWrap, theme.elevation.raised, { backgroundColor: colors.surface }]}>
            <Logo variant="icon" size={52} />
          </View>
        </View>
      </View>

      {/* live meeting */}
      <Float style={[styles.pos, { top: '9%', left: '6%' }]}>
        <View style={card}>
          <View style={styles.row}>
            <View style={[styles.badge, { backgroundColor: colors.primarySoft }]}>
              <Video size={14} color={colors.primary} />
            </View>
            <View>
              <Text variant="label">Weekly sync</Text>
              <View style={styles.row}>
                <View style={[styles.liveDot, { backgroundColor: colors.danger }]} />
                <Text variant="micro" tone="muted">
                  RECORDING · 12:04
                </Text>
              </View>
            </View>
          </View>
          <View style={styles.wave}>
            {WAVE.map((h, i) => (
              <View key={i} style={[styles.bar, { height: h, backgroundColor: i < 8 ? colors.primary : colors.border }]} />
            ))}
          </View>
        </View>
      </Float>

      {/* reminder chip */}
      <Float delay={700} distance={5} style={[styles.pos, { top: '14%', right: '5%' }]}>
        <View style={[styles.chip, theme.elevation.raised, { backgroundColor: colors.surface }]}>
          <Bell size={13} color={colors.warning} />
          <Text variant="micro">Follow up · 3 PM</Text>
        </View>
      </Float>

      {/* AI summary */}
      <Float delay={1200} style={[styles.pos, { bottom: '9%', right: '6%' }]}>
        <View style={[card, styles.summary]}>
          <View style={styles.row}>
            <View style={[styles.badge, { backgroundColor: colors.successSoft }]}>
              <Sparkles size={14} color={colors.success} />
            </View>
            <Text variant="label">Summary ready</Text>
          </View>
          <View style={[styles.line, { width: '100%', backgroundColor: colors.surfaceMuted }]} />
          <View style={[styles.line, { width: '72%', backgroundColor: colors.surfaceMuted }]} />
          <View style={[styles.line, { width: '86%', backgroundColor: colors.surfaceMuted }]} />
        </View>
      </Float>

      {/* calendar chip */}
      <Float delay={400} distance={5} style={[styles.pos, { bottom: '16%', left: '6%' }]}>
        <View style={[styles.chip, theme.elevation.raised, { backgroundColor: colors.surface }]}>
          <CalendarCheck size={13} color={colors.info} />
          <Text variant="micro">Calendar synced</Text>
        </View>
      </Float>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    width: '100%',
    aspectRatio: 1.1,
    overflow: 'hidden',
  },
  center: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    // the SVG rings are centred at 52% height
    paddingTop: '4%',
  },
  iconHalo: {
    padding: 12,
    borderRadius: 40,
  },
  iconWrap: {
    padding: 10,
    borderRadius: 26,
  },
  pos: {
    position: 'absolute',
  },
  card: {
    padding: 10,
    gap: 8,
  },
  summary: {
    width: 150,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  badge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: -4,
  },
  wave: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 22,
  },
  bar: {
    width: 3,
    borderRadius: 2,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
  },
  line: {
    height: 6,
    borderRadius: 3,
  },
});
