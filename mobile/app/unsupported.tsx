import { Redirect } from "expo-router";
import { useAccess } from "../src/auth/useAccess";
import { useLogout } from "../src/auth/auth.hooks";
import { Body, BrandMark, Button, Card, Illustration, Screen, Splash, Title } from "../src/ui/components";

export default function Unsupported() {
  const { loading, access } = useAccess();
  const logout = useLogout();
  if (loading) return <Splash />;
  if (access === "signed-out") return <Redirect href="/login" />;
  if (access === "ok") return <Redirect href="/today" />;
  if (access === "partner") return <Redirect href="/trips" />;
  return (
    <Screen>
      <BrandMark />
      <Card>
        <Illustration name="emptyPlate" width={140} />
        <Title>Not available yet</Title>
        <Body>This app is for mess owners (Messwala) and delivery partners. Kitchen Staff and Student accounts are not supported in the mobile app yet. Use the website instead.</Body>
        <Button label="Sign out" variant="secondary" onPress={() => logout.mutate()} busy={logout.isPending} />
      </Card>
    </Screen>
  );
}
