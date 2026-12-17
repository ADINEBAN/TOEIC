import { Redirect, Stack, usePathname } from "expo-router";
import { Platform, StyleSheet, View } from "react-native";

import DiamondRewardToastHost from "@/src/components/common/DiamondRewardToast";
import { useDesktopShellController } from "@/src/components/user/DesktopShellContext";
import { FloatingChatProvider } from "@/src/components/user/FloatingChatOverlay";
import WebDesktopSidebar from "@/src/components/user/WebDesktopSidebar";
import { useAuth } from "@/src/hooks/use-auth";
import { useAppTheme } from "@/src/store/theme-store";
import { useResponsiveLayout } from "@/src/utils/responsive";

function UserNavigatorShell() {
  const pathname = usePathname();
  const { theme } = useAppTheme();
  const { isDesktopWeb } = useResponsiveLayout();
  const { Provider, contextValue, sidebarHidden } = useDesktopShellController(pathname);
  const c = theme.colors;

  const stack = (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: Platform.OS === "web" ? "none" : "fade",
        contentStyle: { backgroundColor: c.background },
      }}
    >
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="onboarding" />
      <Stack.Screen name="roadmap" />
      <Stack.Screen name="grammar" />
      <Stack.Screen name="notebook" />
      <Stack.Screen name="lesson" />
      <Stack.Screen name="exam" />
      <Stack.Screen name="attempt-review" />
      <Stack.Screen name="practice-module" />
      <Stack.Screen name="practice-session" />
      <Stack.Screen name="practice-attempt-review" />
      <Stack.Screen name="path-complete" />
      <Stack.Screen name="mistakes" />
      <Stack.Screen name="arena" />
      <Stack.Screen name="youtube-studio" />
      <Stack.Screen name="document-exam" />
      <Stack.Screen name="dictionary" />
      <Stack.Screen name="leaderboard" />
      <Stack.Screen name="shop" />
      <Stack.Screen name="subscription" />
    </Stack>
  );

  return (
    <Provider value={contextValue}>
      <FloatingChatProvider>
        <View style={[styles.root, { backgroundColor: c.background }]}>
          {isDesktopWeb ? (
            <View style={styles.desktopRow}>
              <View style={[styles.sidebarSlot, sidebarHidden ? styles.sidebarSlotHidden : null]}>
                <WebDesktopSidebar />
              </View>
              <View style={styles.contentSlot}>{stack}</View>
            </View>
          ) : (
            stack
          )}
          <DiamondRewardToastHost />
        </View>
      </FloatingChatProvider>
    </Provider>
  );
}

export default function UserLayout() {
  const { auth, isHydrated } = useAuth();

  if (!isHydrated) {
    return null;
  }

  if (!auth.accessToken) {
    return <Redirect href="/" />;
  }

  return <UserNavigatorShell />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  desktopRow: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
    overflow: "hidden",
  },
  sidebarSlot: {
    flexShrink: 0,
    height: "100%",
    minHeight: 0,
  },
  sidebarSlotHidden: {
    display: "none",
  },
  contentSlot: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
  },
});
