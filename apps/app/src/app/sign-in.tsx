import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/icon";
import { AppText, BrandGradient, BrandMark, Button, Eyebrow, Field, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useIsWide, useTheme } from "@/hooks/use-theme";
import { useAuth } from "@/lib/context";

export default function SignIn() {
  const t = useTheme();
  const auth = useAuth();
  const insets = useSafeAreaInsets();
  const wide = useIsWide();
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const signUp = mode === "signUp";
  const error = localError ?? auth.error;

  async function submit() {
    if (busy) return;
    setLocalError(null);
    if (!email.trim() || !password) return setLocalError("Enter your email and password.");
    if (signUp && !name.trim()) return setLocalError("Enter your name.");
    setBusy(true);
    try {
      if (signUp) await auth.signUp({ email: email.trim(), password, name: name.trim() });
      else await auth.signIn(email.trim(), password);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <View style={styles.form}>
      <View style={{ gap: 6 }}>
        <AppText variant="label" tone="accent">
          {signUp ? "Create your drive" : "Welcome back"}
        </AppText>
        <AppText variant="title">{signUp ? "Make an account" : "Sign in to Chat Drive"}</AppText>
        <AppText tone="muted">
          {signUp ? "One account. Your chats on every device." : "Pick up where you left off, on any device."}
        </AppText>
      </View>

      <View style={{ gap: Spacing.md }}>
        {signUp ? (
          <Field
            icon="person"
            value={name}
            onChangeText={setName}
            placeholder="Name"
            autoComplete="name"
            textContentType="name"
            returnKeyType="next"
            onSubmitEditing={() => emailRef.current?.focus()}
            accessibilityLabel="Name"
          />
        ) : null}
        <Field
          ref={emailRef}
          icon="mail"
          value={email}
          onChangeText={setEmail}
          placeholder="Email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
          accessibilityLabel="Email"
        />
        <Field
          ref={passwordRef}
          icon="lock"
          value={password}
          onChangeText={setPassword}
          placeholder="Password"
          secureTextEntry
          autoComplete={signUp ? "new-password" : "current-password"}
          textContentType={signUp ? "newPassword" : "password"}
          returnKeyType="go"
          onSubmitEditing={submit}
          accessibilityLabel="Password"
        />
        {error ? (
          <View style={[styles.error, { backgroundColor: t.dangerSoft }]} accessibilityRole="alert">
            <Icon name="error" size={16} color={t.danger} />
            <AppText variant="small" tone="danger" style={{ flex: 1 }}>
              {error}
            </AppText>
          </View>
        ) : null}
        <Button title={signUp ? "Create account" : "Sign in"} onPress={submit} loading={busy} style={{ marginTop: 6 }} />
      </View>

      <Touchable
        onPress={() => {
          setMode(signUp ? "signIn" : "signUp");
          setLocalError(null);
        }}
        style={styles.switch}
        hoverStyle={{ opacity: 0.8 }}
        accessibilityRole="button"
      >
        <AppText variant="small" tone="muted">
          {signUp ? "Already have an account? " : "New here? "}
          <AppText variant="smallStrong" tone="accent">
            {signUp ? "Sign in" : "Create an account"}
          </AppText>
        </AppText>
      </Touchable>
    </View>
  );

  const hero = (
    <BrandGradient angle="diagonal" style={[styles.hero, wide ? styles.heroWide : { paddingTop: insets.top + 28 }]}>
      <View
        style={[styles.heroGlow, Platform.OS === "web" ? ({ backgroundColor: "rgba(255,255,255,0.22)", filter: "blur(70px)" } as object) : { backgroundColor: "rgba(255,255,255,0.08)" }]}
        pointerEvents="none"
      />
      <View style={styles.heroTop}>
        <Eyebrow tone="onAccent">Everything you send yourself</Eyebrow>
        <BrandMark size={26} tone="white" />
      </View>
      <View style={{ gap: 6 }}>
        <AppText variant="display" tone="onAccent" style={wide ? { fontSize: 64, lineHeight: 66 } : { fontSize: 46, lineHeight: 50 }}>
          {"Every note kept.\nNothing lost."}
        </AppText>
        <AppText tone="onAccent" style={{ opacity: 0.82, maxWidth: 380 }}>
          Links, photos, files and notes, sent to yourself as chats and synced to every device.
        </AppText>
      </View>
    </BrandGradient>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.background }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      {wide ? (
        <View style={styles.split}>
          <View style={{ flex: 1.1, padding: 14 }}>{hero}</View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.wideForm} keyboardShouldPersistTaps="handled">
            <View style={{ width: "100%", maxWidth: 400 }}>{form}</View>
          </ScrollView>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
          {hero}
          <View style={{ paddingHorizontal: Spacing.xl, paddingTop: Spacing.xl }}>{form}</View>
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  split: { flex: 1, flexDirection: "row" },
  wideForm: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: Spacing.xxl },
  hero: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.xxl, gap: 56, overflow: "hidden", borderBottomLeftRadius: 32, borderBottomRightRadius: 32 },
  heroWide: { flex: 1, borderRadius: 30, padding: 40, justifyContent: "space-between" },
  heroGlow: { position: "absolute", width: 420, height: 420, borderRadius: 210, top: -180, right: -140 },
  heroTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  form: { gap: Spacing.xl },
  error: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: Radius.sm },
  switch: { alignSelf: "center", paddingVertical: 6, paddingHorizontal: 10, borderRadius: Radius.sm },
});
