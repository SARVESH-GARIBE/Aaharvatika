import { useState } from "react";
import { Redirect, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createMessRequestSchema, MAHARASHTRA_CITIES, type CreateMessRequest } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { Body, Button, Card, Chip, Field, SearchField, Splash, Title } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { ME_KEY } from "./auth.hooks";
import * as api from "./signup.api";
import { useAccess } from "./useAccess";

/** A new messwala creates their mess. It is active at once. */
export default function NewMessScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { loading, access } = useAccess();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: CreateMessRequest) => api.createMess(body),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ME_KEY });
      router.replace("/");
    },
  });

  if (loading) return <Splash />;
  if (access === "signed-out") return <Redirect href="/login" />;

  function submit() {
    const r = createMessRequestSchema.safeParse({ name, city: city || undefined });
    if (!r.success) return setProblem(r.error.issues[0]?.message ?? "Check the details");
    if (!city) return setProblem("Choose the city");
    setProblem(null);
    create.mutate(r.data);
  }

  const matches = MAHARASHTRA_CITIES.filter((c) => c.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 12);
  return (
    <Page>
      <Title>Create your mess</Title>
      <Card>
        <Field label="Mess name" value={name} onChangeText={setName} />
        <SearchField label="Search city" placeholder="Search your city" value={search} onChangeText={setSearch} />
        <ChipRow>
          {matches.map((c) => (
            <Chip key={c} label={c} on={city === c} onPress={() => setCity(c)} />
          ))}
        </ChipRow>
        {city ? <Body tone="muted">{`City: ${city}`}</Body> : null}
        {problem ? <Body tone="error">{problem}</Body> : null}
        {create.isError ? <Body tone="error">{describeError(create.error).message}</Body> : null}
        <Button label="Create mess" onPress={submit} busy={create.isPending} />
      </Card>
      <Button label="Cancel" variant="secondary" onPress={() => router.replace("/")} />
    </Page>
  );
}
