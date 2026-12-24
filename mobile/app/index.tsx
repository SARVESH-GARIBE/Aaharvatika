import { Redirect } from "expo-router";
import { useAccess } from "../src/auth/useAccess";
import { Body, BrandMark, Button, Card, Illustration, Screen, Splash, Title } from "../src/ui/components";
import { describeError } from "../src/lib/errors";
import { useMe } from "../src/auth/auth.hooks";

export default function Index() {
  const { loading, error, access } = useAccess();
  const me = useMe();
  if (loading) return <Splash />;
  if (error) {
    return (
      <Screen>
        <BrandMark />
        <Card>
          <Illustration name="cookingPot" width={140} />
          <Title>Cannot connect</Title>
          <Body tone="error">{describeError(error).message}</Body>
          <Button label="Try again" onPress={() => void me.refetch()} />
        </Card>
      </Screen>
    );
  }
  if (access === "signed-out") return <Redirect href="/login" />;
  if (access === "unsupported") return <Redirect href="/unsupported" />;
  if (access === "partner") return <Redirect href="/trips" />;
  return <Redirect href="/today" />;
}
