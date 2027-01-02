import { useState } from "react";
import { useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { registerRequestSchema, verifyEmailRequestSchema, type CurrentUserResponse, type RegisterRequest } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, BrandMark, Button, Card, Field } from "../ui/components";
import { Page } from "../ui/layout";
import { dropCachedData, ME_KEY } from "./auth.hooks";
import * as api from "./signup.api";

/** A new account for a mess owner or kitchen staff. Students never sign up: they use WhatsApp. */
export default function SignUpScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  /** Set once a code was emailed: the screen then asks for it. */
  const [sentTo, setSentTo] = useState<string | null>(null);

  const signedIn = (me: CurrentUserResponse) => {
    dropCachedData(client);
    client.setQueryData(ME_KEY, me);
  };
  const create = useMutation({
    mutationFn: async (body: RegisterRequest) => {
      // The server says whether an emailed code is needed. If it cannot be asked, the code flow is used.
      const needsCode = await api.getAuthConfig().then((c) => c.emailVerificationRequired, () => true);
      if (needsCode) return { sent: await api.startRegistration(body) };
      return { me: await api.register(body) };
    },
    onSuccess: (r) => (r.me ? signedIn(r.me) : setSentTo(r.sent!.email)),
  });
  const verify = useMutation({ mutationFn: api.verifyEmail, onSuccess: signedIn });
  const resend = useMutation({ mutationFn: api.resendCode });

  function submit() {
    if (sentTo) {
      const r = verifyEmailRequestSchema.safeParse({ email: sentTo, code });
      if (!r.success) return setProblem("Enter the 6-digit code");
      setProblem(null);
      return verify.mutate(r.data);
    }
    const r = registerRequestSchema.safeParse({ name, email, password });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the details");
    setProblem(null);
    create.mutate(r.data);
  }

  const error = create.error ?? verify.error ?? resend.error;
  return (
    <Page>
      <BrandMark size={48} caption={sentTo ? `We sent a 6-digit code to ${sentTo}.` : "Create your account."} />
      <Card>
        {sentTo ? (
          <Field label="Verification code" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} />
        ) : (
          <>
            <Field label="Your name" value={name} onChangeText={setName} autoCapitalize="words" />
            <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            <Field label="Password" hint="At least 10 characters." value={password} onChangeText={setPassword} reveal autoCapitalize="none" autoCorrect={false} />
          </>
        )}
        {problem ? <Body tone="error">{problem}</Body> : null}
        {error ? <Body tone="error">{describeError(error).message}</Body> : null}
        <Button label={sentTo ? "Verify and create account" : "Create account"} onPress={submit} busy={create.isPending || verify.isPending} />
        {sentTo ? <Button label="Resend code" variant="secondary" busy={resend.isPending} onPress={() => resend.mutate(sentTo)} /> : null}
        {sentTo ? <Button label="Change details" variant="secondary" onPress={() => (setSentTo(null), setCode(""), verify.reset())} /> : null}
      </Card>
      <Button label="Back to sign in" variant="secondary" onPress={() => router.back()} />
    </Page>
  );
}
