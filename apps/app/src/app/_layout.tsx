import { GeistMono_400Regular, GeistMono_500Medium } from "@expo-google-fonts/geist-mono";
import { InstrumentSerif_400Regular, InstrumentSerif_400Regular_Italic } from "@expo-google-fonts/instrument-serif";
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from "@expo-google-fonts/inter";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, type ComponentType, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { ToastProvider } from "@/components/overlay";
import { Spinner } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { useAuth } from "@/lib/context";
import { AppProviders } from "@/lib/providers";

SplashScreen.preventAutoHideAsync().catch(() => {});

// The fake backend is only bundled when EXPO_PUBLIC_FAKE_BACKEND=1 (the env var is inlined, so
// the dead branch and its require are dropped from production bundles).
const Providers: ComponentType<{ children: ReactNode }> =
  process.env.EXPO_PUBLIC_FAKE_BACKEND === "1"
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("@/dev/fake-providers") as typeof import("@/dev/fake-providers")).FakeProviders
    : AppProviders;

export const unstable_settings = {
  anchor: "(app)",
};

export default function RootLayout() {
  // Brand fonts (see constants/theme.ts Fonts). Rendering waits for them so text never reflows;
  // if loading fails the system fonts are used.
  const [fontsLoaded, fontError] = useFonts({
    InstrumentSerif_400Regular,
    InstrumentSerif_400Regular_Italic,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    GeistMono_400Regular,
    GeistMono_500Medium,
  });
  if (!fontsLoaded && !fontError) return null;
  return (
    <Providers>
      <RootNavigator />
    </Providers>
  );
}

function RootNavigator() {
  const t = useTheme();
  const auth = useAuth();
  const signedOut = auth.status === "signedOut";

  useEffect(() => {
    if (auth.status !== "loading") SplashScreen.hideAsync().catch(() => {});
  }, [auth.status]);

  const base = t.scheme === "dark" ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...base,
    colors: { ...base.colors, background: t.background, card: t.surface, primary: t.accent, text: t.text, border: t.border },
  };

  return (
    <ThemeProvider value={navTheme}>
      <ToastProvider>
        <StatusBar style={t.scheme === "dark" ? "light" : "dark"} />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.background } }}>
          {/* While auth is loading the app screens stay mounted (they show a spinner until the
              client exists), so a deep link such as /quick-send survives the startup check. */}
          <Stack.Protected guard={!signedOut} redirectTo="sign-in">
            <Stack.Screen name="(app)" />
            <Stack.Screen name="quick-send" options={{ animation: "none" }} />
          </Stack.Protected>
          <Stack.Protected guard={signedOut}>
            <Stack.Screen name="sign-in" options={{ animation: "fade" }} />
          </Stack.Protected>
        </Stack>
        {auth.status === "loading" ? (
          <View style={[StyleSheet.absoluteFill, styles.loading, { backgroundColor: t.background }]}>
            <Spinner />
          </View>
        ) : null}
      </ToastProvider>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  loading: { alignItems: "center", justifyContent: "center" },
});
