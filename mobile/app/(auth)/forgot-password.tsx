import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { forgotPasswordRequestSchema } from "@aaharvatika/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getResetAvailability, requestPasswordReset } from "../../src/auth/auth.api";
import { describeError } from "../../src/lib/errors";
import { Body, BrandMark, Button, Card, Field, Illustration, Title } from "../../src/ui/components";
import { colors, space } from "../../src/ui/theme";

/**
 * Forgot password, for every login role (owner, kitchen staff, delivery partner). The person types their account e-mail;
 * the server sends a reset link to it and answers the same whether or not the address is registered. The link opens the
 * website's reset page (a browser on this phone or any other device), where the new password is chosen.
 */
export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const router = useRouter();
  const availability = useQuery({ queryKey: ["auth", "reset-availability"], queryFn: getResetAvailability, retry: false });
  const send = useMutation({ mutationFn: (address: string) => requestPasswordReset(address) });

  function submit() {
    const parsed = forgotPasswordRequestSchema.safeParse({ email });
    if (!parsed.success) return setProblem("Enter the email address of your account.");
    setProblem(null);
    send.mutate(parsed.data.email);
  }
  const serverProblem = send.error ? describeError(send.error) : null;
  const unavailable = availability.data?.available === false;

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: "center", gap: space.lg }}>
          <Illustration name="thali" width={120} />
          <BrandMark size={48} caption="Reset your password." />
        </View>
        <Card>
          {send.isSuccess ? (
            <>
              <Title>Check your email</Title>
              <Body>{`If ${email.trim()} belongs to an Aaharvatika account, a reset link is on its way. It works once and expires in 30 minutes. Open it to choose a new password, then sign in here with it.`}</Body>
              <Button label="Back to sign in" onPress={() => router.replace("/login")} />
            </>
          ) : (
            <>
              <Body tone="muted">Enter the email address of your account. We will send you a link to choose a new password.</Body>
              <Field label="Email" placeholder="Email" autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="email" keyboardType="email-address" value={email} onChangeText={setEmail} />
              {unavailable ? <Body tone="error">Password reset by email is not set up on this server. Ask your messwala or the Aaharvatika team to help.</Body> : null}
              {problem ? <Body tone="error">{problem}</Body> : null}
              {serverProblem ? <Body tone="error">{serverProblem.message}</Body> : null}
              <Button label="Send reset link" onPress={submit} busy={send.isPending} disabled={unavailable} />
              <Button label="Back to sign in" variant="secondary" onPress={() => router.back()} />
            </>
          )}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  content: { flexGrow: 1, justifyContent: "center", padding: space.xl, gap: space.xl },
});
