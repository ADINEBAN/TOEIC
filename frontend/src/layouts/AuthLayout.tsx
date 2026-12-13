import { LinearGradient } from "expo-linear-gradient";
import { ReactNode, useEffect, useState } from "react";
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAppTheme } from "@/src/store/theme-store";
import { useResponsiveLayout } from "@/src/utils/responsive";

type AuthLayoutProps = {
  children: ReactNode;
  compact?: boolean;
  scrollable?: boolean;
  mode?: "login" | "register";
};

export default function AuthLayout({
  children,
  compact = false,
  scrollable = true,
  mode = "login",
}: AuthLayoutProps) {
  const { theme } = useAppTheme();
  const { width, screenPadding, isShort, isNarrow, insets } = useResponsiveLayout();
  const c = theme.colors;
  const isWideWeb = Platform.OS === "web" && width >= 640;

  const [enterAnim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.timing(enterAnim, {
      toValue: 1,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [enterAnim]);

  const cardTranslateY = enterAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  const maxCardWidth = mode === "register" ? 456 : 416;

  const cardBody = (
    <Animated.View
      style={[
        styles.centerSlot,
        {
          maxWidth: maxCardWidth,
          opacity: enterAnim,
          transform: [{ translateY: cardTranslateY }],
        },
      ]}
    >
      <View
        style={[
          styles.cardShell,
          {
            backgroundColor: c.isDark ? "#111827" : "#FFFFFF",
            borderColor: c.isDark ? "rgba(148, 163, 184, 0.16)" : "#E2E8F0",
            borderRadius: isNarrow ? 18 : 20,
            paddingHorizontal: isWideWeb ? 32 : isNarrow ? 18 : 24,
            paddingVertical: isWideWeb ? 32 : compact || isShort ? 20 : 26,
          },
        ]}
      >
        {children}
      </View>
    </Animated.View>
  );

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: c.isDark ? "#0B1120" : "#F8FAFC" }]}>
      <StatusBar barStyle={c.isDark ? "light-content" : "dark-content"} />

      <LinearGradient
        colors={
          c.isDark
            ? ["#0B1120", "#0F172A"]
            : ["#F8FAFC", "#F1F5F9"]
        }
        end={{ x: 1, y: 1 }}
        pointerEvents="none"
        start={{ x: 0, y: 0 }}
        style={StyleSheet.absoluteFill}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.flex}
      >
        {scrollable ? (
          <ScrollView
            bounces={false}
            contentContainerStyle={[
              styles.scrollContent,
              {
                paddingBottom: Math.max(insets.bottom, 16) + 12,
                paddingHorizontal: isWideWeb ? 24 : screenPadding,
                paddingTop: isWideWeb ? 24 : isShort ? 12 : 20,
              },
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {cardBody}
          </ScrollView>
        ) : (
          <View
            style={[
              styles.scrollContent,
              {
                paddingBottom: Math.max(insets.bottom, 16) + 12,
                paddingHorizontal: isWideWeb ? 24 : screenPadding,
                paddingTop: isWideWeb ? 24 : isShort ? 12 : 20,
              },
            ]}
          >
            {cardBody}
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
  },
  centerSlot: {
    alignSelf: "center",
    width: "100%",
  },
  cardShell: {
    borderWidth: 1,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.06,
    shadowRadius: 28,
    width: "100%",
  },
});
