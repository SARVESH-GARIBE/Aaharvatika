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
  it("sends Kitchen Staff to the kitchen screens, not the Messwala ones", async () => {
    installFakeApi({ "GET /auth/me": { body: kitchenMe } });
    await renderRouter(tree, { initialUrl: "/today" });
    await waitFor(() => expect(screen).toHavePathname("/kitchen-today"));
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
  it("turns autocorrect and spell check off on both fields", async () => {
    installFakeApi({ "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } } });
    await renderRouter(tree, { initialUrl: "/login" });
    for (const label of ["Email", "Password"]) {
      const field = await screen.findByLabelText(label);
      expect(field.props.autoCorrect).toBe(false);
      expect(field.props.spellCheck).toBe(false);
    }
  });
  it("sends the password exactly as typed, spaces included", async () => {
    const { calls } = installFakeApi({
      "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } },
      "POST /auth/login": { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "bad" } } },
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "  A@B.com ");
    await fireEvent.changeText(screen.getByLabelText("Password"), " Pa ss%1 ");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await screen.findByText("Wrong email or password.");
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /auth/login")?.init.body))).toEqual({ email: "a@b.com", password: " Pa ss%1 " });
  });
  it("checks the session right after signing in and says so when the phone did not keep it", async () => {
    const { calls } = installFakeApi({
      "GET /auth/me": { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x", requestId: "req-me" } } },
      "POST /auth/login": { body: messwalaMe },
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
    await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    const meCallsBefore = calls.filter((c) => c.key === "GET /auth/me").length;
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await screen.findByText(/did not keep the sign-in/);
    await screen.findByText("Reference: req-me");
    expect(calls.filter((c) => c.key === "GET /auth/me").length).toBe(meCallsBefore + 1);
    expect(screen).toHavePathname("/login");
  });
  it("lands on Today when the session check after sign-in succeeds, using the checked account", async () => {
    let signedIn = false;
    const { calls } = installFakeApi({
      "GET /auth/me": () => (signedIn ? { body: messwalaMe } : { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } }),
      "POST /auth/login": () => {
        signedIn = true;
        return { body: messwalaMe };
      },
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await fireEvent.changeText(screen.getByLabelText("Email"), "a@b.com");
    await fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await waitFor(() => expect(screen).toHavePathname("/today"));
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf("POST /auth/login")).toBeLessThan(keys.lastIndexOf("GET /auth/me"));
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
