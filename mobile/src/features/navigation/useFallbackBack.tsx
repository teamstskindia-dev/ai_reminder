import { router, useFocusEffect, type Href } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import { BackHandler } from 'react-native';

import { IconButton } from '@/components/ui/IconButton';

/**
 * For a screen that can be opened with nothing behind it (from a notification or a deep link): the
 * header then has no back arrow and the phone's back button closes the app. In that case this returns
 * a `headerLeft` that goes to `fallback`, and the phone's back button goes there too. With a screen
 * behind it, it returns undefined and the normal back arrow is kept.
 *
 * The back stack is read once the screen is focused, not while rendering (React Navigation warns that
 * focus state read during render can be stale).
 */
export function useFallbackBack(fallback: Href = '/home'): (() => ReactNode) | undefined {
  const [nothingBehind, setNothingBehind] = useState(false);

  useFocusEffect(
    useCallback(() => {
      const alone = !router.canGoBack();
      setNothingBehind(alone);
      if (!alone) return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        router.replace(fallback);
        return true;
      });
      return () => sub.remove();
    }, [fallback]),
  );

  if (!nothingBehind) return undefined;
  return function FallbackBackButton() {
    return <IconButton icon={ArrowLeft} accessibilityLabel="Back" onPress={() => router.replace(fallback)} />;
  };
}
