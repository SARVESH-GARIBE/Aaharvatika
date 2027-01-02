import { useState } from "react";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { forgotPasswordRequestSchema } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, BrandMark, Button, Card, Field } from "../ui/components";
import { Page } from "../ui/layout";
import * as api from "./signup.api";

/** Asks for a reset link. The link in the email opens the website, where the new password is chosen. */
export default function ForgotPasswordScreen() {
  const router = useRouter();
  const availability = useQuery({ queryKey: ["auth", "reset-availability"], queryFn: api.getResetAvailability, retry: false });
  const send = useMutation({ mutationFn: api.requestPasswordReset });
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  function submit() {
    const r = forgotPasswordRequestSchema.safeParse({ email });
    if (!r.success) return setProblem("Enter a valid email address.");
    setProblem(null);
    send.mutate(r.data.email);
  }

  return (
    <Page>
      <BrandMark size={48} caption="Forgot your password?" />
      <Card>
        {availability.data?.available === false ? (
          <Body tone="muted">Email sending is not set up, so no reset link can be sent. Please contact Aaharvatika support.</Body>
        ) : (
          <>
            <Body tone="muted">Enter your registered email. The link we send opens the website, where you set a new password.</Body>
            <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            {problem ? <Body tone="error">{problem}</Body> : null}
            {send.isError ? <Body tone="error">{describeError(send.error).message}</Body> : null}
            {send.isSuccess ? <Body>{send.data.delivered ? "If an account exists for that email, a reset link is on its way. It expires in 30 minutes." : "Development mode: no email was sent."}</Body> : null}
            <Button label="Send reset link" onPress={submit} busy={send.isPending} />
          </>
        )}
      </Card>
      <Button label="Back to sign in" variant="secondary" onPress={() => router.back()} />
    </Page>
  );
}
