import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { citySchema, createMessRequestSchema, registerRequestSchema, verifyEmailRequestSchema, type CurrentUserResponse } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, Button, Card, Field, Title } from "../ui/components";
import { colors, space } from "../ui/theme";
import { createMess, registerAccount, signUpNeedsCode, startRegistration, verifyRegistration } from "./auth.api";
import { dropCachedData, ME_KEY } from "./auth.hooks";
import { fetchMe } from "./auth.api";

type Step = "details" | "code" | "mess" | "done";

/**
 * Create an account and register a mess: a flow of its own, never the sign-in form. The account comes first (directly,
 * or with an emailed code when the server needs one), then the mess; the new owner becomes its MESSWALA and signs in.
 * If the account was created but the mess could not be, the owner stays signed in and only the mess is retried.
 */
export default function RegisterScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("details");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [messName, setMessName] = useState("");
  const [city, setCity] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ message: string; requestId?: string | undefined } | null>(null);
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<CurrentUserResponse | null>(null);

  const fail = (err: unknown) => setFailure(describeError(err));

  /** Validates every field at once, so each wrong one is named. Returns the clean values, or null. */
  function check() {
    const next: Record<string, string> = {};
    const account = registerRequestSchema.safeParse({ name, email, password });
    if (!account.success) for (const i of account.error.issues) next[String(i.path[0])] ??= i.message;
    const cityValue = city.trim() ? MATCH(city.trim()) : undefined;
    if (city.trim() && cityValue === undefined) next["city"] = "Choose a city in Maharashtra, spelled as in the list, or leave it empty";
    const mess = createMessRequestSchema.safeParse({ name: messName, ...(cityValue ? { city: cityValue } : {}) });
    if (!mess.success) for (const i of mess.error.issues) next[i.path[0] === "name" ? "messName" : String(i.path[0])] ??= i.message;
    setErrors(next);
    return Object.keys(next).length === 0 && account.success && mess.success ? { account: account.data, mess: mess.data } : null;
  }

  async function addMess() {
    const parsed = createMessRequestSchema.safeParse({ name: messName, ...(MATCH(city.trim()) ? { city: MATCH(city.trim()) } : {}) });
    if (!parsed.success) return setErrors({ messName: parsed.error.issues[0]?.message ?? "Enter the mess name" });
    await createMess(parsed.data);
    setMe(await fetchMe());
    setStep("done");
  }

  async function submitDetails() {
    if (busy) return;
    setFailure(null);
    const values = check();
    if (!values) return;
    setBusy(true);
    try {
      if (await signUpNeedsCode()) {
        await startRegistration(values.account);
        setStep("code");
      } else {
        await registerAccount(values.account);
        setStep("mess");
        await addMess();
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode() {
    if (busy) return;
    setFailure(null);
    const parsed = verifyEmailRequestSchema.safeParse({ email, code });
    if (!parsed.success) return setErrors({ code: "Enter the 6-digit code" });
    setErrors({});
    setBusy(true);
    try {
      await verifyRegistration(parsed.data);
      setStep("mess");
      await addMess();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function retryMess() {
    if (busy) return;
    setFailure(null);
    setBusy(true);
    try {
      await addMess();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    dropCachedData(qc);
    qc.setQueryData(ME_KEY, me); // the gate then opens the Messwala screens
  }

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        {step === "done" ? (
          <Card title="Your mess is ready">
            <Body>{`Your account and "${messName.trim()}" have been created. You are the owner.`}</Body>
            <Button label="Open my dashboard" onPress={finish} />
          </Card>
        ) : step === "code" ? (
          <Card title="Check your email">
            <Body>{`We sent a 6-digit code to ${email.trim()}. It expires in 10 minutes.`}</Body>
            <Field label="Verification code" keyboardType="number-pad" maxLength={6} value={code} onChangeText={setCode} error={errors["code"] ?? null} />
            {failure ? <Body tone="error">{failure.message}</Body> : null}
            <Button label="Verify and create my mess" onPress={() => void submitCode()} busy={busy} />
            <Button label="Back" variant="secondary" onPress={() => (setStep("details"), setFailure(null))} disabled={busy} />
          </Card>
        ) : step === "mess" ? (
          <Card title="One more step">
            <Body>Your account is created, but the mess could not be set up yet. Check the name and try again.</Body>
            <Field label="Mess name" value={messName} onChangeText={setMessName} error={errors["messName"] ?? null} />
            {failure ? <Body tone="error">{failure.message}</Body> : null}
            <Button label="Create my mess" onPress={() => void retryMess()} busy={busy} />
          </Card>
        ) : (
          <>
            <Title>Create an account</Title>
            <Card title="You">
              <Field label="Your name" value={name} onChangeText={setName} error={errors["name"] ?? null} autoCapitalize="words" autoComplete="name" />
              <Field label="Email" value={email} onChangeText={setEmail} error={errors["email"] ?? null} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" />
              <Field label="Password" reveal value={password} onChangeText={setPassword} error={errors["password"] ?? null} autoCapitalize="none" autoCorrect={false} autoComplete="new-password" />
            </Card>
            <Card title="Your mess">
              <Field label="Mess name" value={messName} onChangeText={setMessName} error={errors["messName"] ?? null} autoCapitalize="words" />
              <Field label="City (optional)" value={city} onChangeText={setCity} error={errors["city"] ?? null} autoCapitalize="words" hint="A city in Maharashtra, for example Pune." />
            </Card>
            {failure ? <Body tone="error">{failure.message}</Body> : null}
            {failure?.requestId ? <Text style={s.ref}>Reference: {failure.requestId}</Text> : null}
            <Button label="Create account" onPress={() => void submitDetails()} busy={busy} />
            <View>
              <Button label="I already have an account" variant="secondary" onPress={() => router.replace("/login")} disabled={busy} />
            </View>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The listed city a person typed (any capitalisation), or undefined. */
function MATCH(text: string): string | undefined {
  if (!text) return undefined;
  const options = (citySchema as unknown as { options: readonly string[] }).options;
  return options.find((c) => c.toLowerCase() === text.toLowerCase());
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  content: { flexGrow: 1, padding: space.xl, gap: space.lg, paddingTop: space.xxl },
  ref: { fontSize: 12, color: colors.muted },
});
