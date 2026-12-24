import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});


describe("route guards", () => {
  it("sends a signed-out user to login", async () => {
    installFakeApi({ "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/login"));
  });
  it("sends a Messwala to Today", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe } });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/today"));
  });
  it("keeps Kitchen Staff out of the Messwala screens", async () => {
    installFakeApi({ "GET /auth/me": { body: kitchenMe } });
    await renderRouter(tree, { initialUrl: "/today" });
    await waitFor(() => expect(screen).toHavePathname("/unsupported"));
  });
  it("signed-out deep link to Billing goes to login", async () => {
    installFakeApi({ "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/billing" });
    await waitFor(() => expect(screen).toHavePathname("/login"));
  });
});

describe("login screen", () => {
  it("rejects an invalid email without calling the server", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "nope");
    await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await screen.findByText("Enter a valid email and your password.");
    expect(calls.some((c) => c.key === "POST /auth/login")).toBe(false);
  });
  it("shows the server message for wrong credentials", async () => {
    installFakeApi({
      "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } },
      "POST /auth/login": { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "bad", requestId: "req-9" } } },
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
    await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await screen.findByText("Wrong email or password.");
    await screen.findByText("Reference: req-9");
  });
  it("signs a Messwala in and lands on Today", async () => {
    let signedIn = false;
    installFakeApi({
      "GET /auth/me": () => (signedIn ? { body: messwalaMe } : { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }),
      "POST /auth/login": () => {
        signedIn = true;
        return { body: messwalaMe };
      },
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "Messwala@Test.dev");
    await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await waitFor(() => expect(screen).toHavePathname("/today"));
  });
});
