import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { studentLoginRequestSchema } from "@aaharvatika/shared";
import { describeError } from "../../src/lib/errors";
import { toInternationalPhone } from "../../src/lib/format";
import { useStudentLogin } from "../../src/auth/auth.hooks";
import { Body, BrandMark, Button, Card, Field, Illustration } from "../../src/ui/components";
import { colors, space } from "../../src/ui/theme";

/** Students have no password: the phone number their mess has on file, plus the code they get by texting LOGIN to the mess on WhatsApp. */
export default function StudentLoginScreen() {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const login = useStudentLogin();
  const router = useRouter();

  function submit() {
    const parsed = studentLoginRequestSchema.safeParse({ phone: toInternationalPhone(phone), code: code.trim() });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check your phone number and the 6-digit code.");
    setProblem(null);
    login.mutate(parsed.data);
  }
  const server = login.error ? describeError(login.error) : null;

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: "center", gap: space.lg }}>
          <Illustration name="thali" width={168} />
          <BrandMark size={56} caption="Student sign-in" />
        </View>
        <Card>
          <Body>Send LOGIN to your mess on WhatsApp. It replies with a 6-digit code. Enter it here with the phone number your mess has for you.</Body>
          <Field label="Phone number" placeholder="+91 98765 43210" keyboardType="phone-pad" autoComplete="tel" autoCorrect={false} spellCheck={false} value={phone} onChangeText={setPhone} />
          <Field label="6-digit code" placeholder="123456" keyboardType="number-pad" maxLength={6} autoCorrect={false} spellCheck={false} value={code} onChangeText={setCode} />
          {problem ? <Body tone="error">{problem}</Body> : null}
          {server ? <Body tone="error">{server.message}</Body> : null}
          {server?.requestId ? <Text style={s.ref}>Reference: {server.requestId}</Text> : null}
          <Button label="Sign in" onPress={submit} busy={login.isPending} />
        </Card>
        <Button label="Back to owner and staff sign-in" variant="secondary" onPress={() => router.back()} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  content: { flexGrow: 1, justifyContent: "center", padding: space.xl, gap: space.xl },
  ref: { fontSize: 12, color: colors.muted },
});
