import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { loginRequestSchema } from "@aaharvatika/shared";
import { describeError } from "../../src/lib/errors";
import { useLogin } from "../../src/auth/auth.hooks";
import { useRouter } from "expo-router";
import { Body, BrandMark, Button, Card, Field, Illustration } from "../../src/ui/components";
import { colors, space } from "../../src/ui/theme";

export default function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const login = useLogin();
  const router = useRouter();

  function submit() {
    const parsed = loginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setProblem("Enter a valid email and your password.");
      return;
    }
    setProblem(null);
    login.mutate(parsed.data);
  }

  const serverProblem = login.error ? describeError(login.error) : null;

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: "center", gap: space.lg }}>
          <Illustration name="thali" width={168} />
          <BrandMark size={56} caption="Sign in to Aaharvatika." />
        </View>
        <Card>
          <Field label="Email" placeholder="Email" autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="email" keyboardType="email-address" value={email} onChangeText={setEmail} />
          <Field label="Password" placeholder="Password" reveal autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="password" value={password} onChangeText={setPassword} />
          <Pressable accessibilityRole="link" accessibilityLabel="Forgot password?" onPress={() => router.push("/forgot-password")} hitSlop={8} style={s.forgot}>
            <Text style={s.forgotText}>Forgot password?</Text>
          </Pressable>
          {problem ? <Body tone="error">{problem}</Body> : null}
          {serverProblem ? <Body tone="error">{serverProblem.message}</Body> : null}
          {serverProblem?.requestId ? <Text style={s.ref}>Reference: {serverProblem.requestId}</Text> : null}
          <Button label="Sign in" onPress={submit} busy={login.isPending} />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  content: { flexGrow: 1, justifyContent: "center", padding: space.xl, gap: space.xl },
  ref: { fontSize: 12, color: colors.muted },
  forgot: { alignSelf: "flex-end", minHeight: 44, justifyContent: "center" },
  forgotText: { fontSize: 14, fontWeight: "600", color: colors.brand600 },
});
