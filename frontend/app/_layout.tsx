import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Platform } from 'react-native';
import 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import AppErrorBoundary from '@/src/components/common/AppErrorBoundary';
import OtaUpdateModal from '@/src/components/common/OtaUpdateModal';
import { AuthProvider } from '@/src/store/auth-store';
import { ThemeProvider, useAppTheme } from '@/src/store/theme-store';
import { VoiceProvider } from '@/src/store/voice-store';

function AppShellNavigator() {
  const { theme } = useAppTheme();

  return (
    <>
      <Stack screenOptions={{ headerShown: false, animation: Platform.OS === 'web' ? 'none' : 'fade' }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="register" options={{ headerShown: false }} />
        <Stack.Screen name="user" options={{ headerShown: false }} />
        <Stack.Screen name="admin/index" options={{ headerShown: false }} />
        <Stack.Screen name="admin/dashboard" options={{ headerShown: false }} />
      </Stack>
      <StatusBar style={theme.colors.isDark ? 'light' : 'dark'} />
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppErrorBoundary>
        <ThemeProvider>
          <AuthProvider>
            <VoiceProvider>
              <AppShellNavigator />
              <OtaUpdateModal />
            </VoiceProvider>
          </AuthProvider>
        </ThemeProvider>
      </AppErrorBoundary>
    </SafeAreaProvider>
  );
}
