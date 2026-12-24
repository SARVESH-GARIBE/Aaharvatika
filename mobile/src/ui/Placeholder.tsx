import { Body, Screen, Title } from "./components";

export function Placeholder({ title }: { title: string }) {
  return (
    <Screen>
      <Title>{title}</Title>
      <Body tone="muted">Coming in the next slice.</Body>
    </Screen>
  );
}
