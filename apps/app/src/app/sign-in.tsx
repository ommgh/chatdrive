import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/icon";
import { AppText, Button, Field, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import { useAuth } from "@/lib/context";

export default function SignIn() {
  const t = useTheme();
  const auth = useAuth();
  const insets = useSafeAreaInsets();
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

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.background }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.border, shadowColor: t.shadow }]}>
          <View style={styles.brand}>
            <View style={[styles.logo, { backgroundColor: t.accent }]}>
              <Icon name="chats" size={26} color={t.onAccent} />
            </View>
            <AppText variant="title">Chat Drive</AppText>
            <AppText tone="muted" style={{ textAlign: "center" }}>
              {signUp ? "Make an account. Your chats sync to every device." : "Your drive, as chats. Sign in to sync."}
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
            <Button title={signUp ? "Create account" : "Sign in"} onPress={submit} loading={busy} style={{ marginTop: 4 }} />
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
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: Spacing.lg },
  card: {
    width: "100%",
    maxWidth: 400,
    padding: Spacing.xl,
    borderRadius: Radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    gap: Spacing.xl,
    shadowOpacity: 1,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 12 },
    elevation: 4,
  },
  brand: { alignItems: "center", gap: Spacing.sm },
  logo: { width: 56, height: 56, borderRadius: 18, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  error: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: Radius.sm },
  switch: { alignSelf: "center", paddingVertical: 6, paddingHorizontal: 10, borderRadius: Radius.sm },
});
