import { Redirect } from "expo-router";
import { redirectFor } from "../src/auth/gate";
import { useAccess } from "../src/auth/useAccess";
import { useLogout } from "../src/auth/auth.hooks";
import { Body, BrandMark, Button, Card, Illustration, Screen, Splash, Title } from "../src/ui/components";

export default function Unsupported() {
  const { loading, access } = useAccess();
  const logout = useLogout();
  if (loading) return <Splash />;
  const away = redirectFor(access, "unsupported");
  if (away) return <Redirect href={away} />;
  return (
    <Screen>
      <BrandMark />
      <Card>
        <Illustration name="emptyPlate" width={140} />
        <Title>No access in this app</Title>
        <Body>This account is not an active mess owner, delivery partner or kitchen staff member of any mess. Students use the website: scan your mess's Kitchen QR with your phone camera.</Body>
        <Button label="Sign out" variant="secondary" onPress={() => logout.mutate()} busy={logout.isPending} />
      </Card>
    </Screen>
  );
}
