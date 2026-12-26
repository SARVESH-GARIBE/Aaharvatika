import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const signedOut = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Sign in" } } };
const newOwner = { user: { id: "u9", email: "new@owner.test", name: "New Owner" }, memberships: [] };
const withMess = { ...messwalaMe, user: newOwner.user };
const body = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));

async function open(routes: Record<string, unknown>) {
  const api = installFakeApi({ "GET /auth/me": signedOut, ...routes } as never);
  await renderRouter(tree, { initialUrl: "/register" });
  return api;
}
async function fillAll(over: Record<string, string> = {}) {
  const v = { "Your name": "New Owner", Email: "new@owner.test", Password: "a-long-passphrase-1", "Mess name": "Annapurna Mess", ...over };
  for (const [label, value] of Object.entries(v)) await fireEvent.changeText(await screen.findByLabelText(label), value);
}

describe("register a mess (Android)", () => {
  it("opens from the sign-in screen as a flow of its own", async () => {
    installFakeApi({ "GET /auth/me": signedOut } as never);
    await renderRouter(tree, { initialUrl: "/login" });
    await fireEvent.press(await screen.findByLabelText("Create an account / register my mess"));
    await screen.findByText("Create an account");
    expect(screen.queryByLabelText("Sign in")).toBeNull();
  });

  it("creates the account directly when the server sends no code, then the mess, then opens the dashboard", async () => {
    const { calls } = await open({
      "GET /auth/config": { body: { emailVerificationRequired: false } },
      "POST /auth/register": { status: 201, body: newOwner },
      "POST /messes": { status: 201, body: { id: "m1" } },
    });
    await fillAll();
    await fireEvent.press(screen.getByLabelText("Create account"));
    await screen.findByText("Your mess is ready");
    expect(body(calls, "POST /auth/register")).toEqual({ name: "New Owner", email: "new@owner.test", password: "a-long-passphrase-1" });
    expect(body(calls, "POST /messes")).toEqual({ name: "Annapurna Mess" });
    expect(calls.some((c) => c.key === "POST /auth/login")).toBe(false); // registration never calls sign-in
  });

  it("with an emailed code: sends it, verifies it, then creates the mess", async () => {
    const { calls } = await open({
      "GET /auth/config": { body: { emailVerificationRequired: true } },
      "POST /auth/register/start": { status: 202, body: { email: "new@owner.test" } },
      "POST /auth/register/verify": { status: 201, body: newOwner },
      "POST /messes": { status: 201, body: { id: "m1" } },
    });
    await fillAll({ "City (optional)": "pune" });
    await fireEvent.press(screen.getByLabelText("Create account"));
    await fireEvent.changeText(await screen.findByLabelText("Verification code"), "123456");
    await fireEvent.press(screen.getByLabelText("Verify and create my mess"));
    await screen.findByText("Your mess is ready");
    expect(body(calls, "POST /auth/register/verify")).toEqual({ email: "new@owner.test", code: "123456" });
    expect(body(calls, "POST /messes")).toEqual({ name: "Annapurna Mess", city: "Pune" });
  });

  it("names each wrong field and calls nothing, instead of 'wrong email or password'", async () => {
    const { calls } = await open({});
    await fillAll({ Email: "nope", Password: "short", "Your name": "" , "Mess name": ""});
    await fireEvent.press(screen.getByLabelText("Create account"));
    await screen.findByText("Mess name is required");
    expect(screen.queryByText("Wrong email or password.")).toBeNull();
    expect(calls.some((c) => c.key.startsWith("POST"))).toBe(false);
  });

  it("a repeated email says so, not 'wrong password'", async () => {
    await open({
      "GET /auth/config": { body: { emailVerificationRequired: false } },
      "POST /auth/register": { status: 409, body: { error: { code: "EMAIL_TAKEN", message: "x" } } },
    });
    await fillAll();
    await fireEvent.press(screen.getByLabelText("Create account"));
    await screen.findByText("An account with this email already exists. Go back and sign in instead.");
  });

  it("if the account was made but the mess failed, only the mess is retried", async () => {
    let tries = 0;
    const { calls } = await open({
      "GET /auth/config": { body: { emailVerificationRequired: false } },
      "POST /auth/register": { status: 201, body: newOwner },
      "POST /messes": () => (++tries === 1 ? { status: 503, body: { error: { code: "SERVICE_UNAVAILABLE", message: "Busy, try again" } } } : { status: 201, body: { id: "m1" } }),
      "GET /auth/me": () => (tries >= 2 ? { body: withMess } : signedOut),
    });
    await fillAll();
    await fireEvent.press(screen.getByLabelText("Create account"));
    await screen.findByText("One more step");
    await fireEvent.press(screen.getByLabelText("Create my mess"));
    await screen.findByText("Your mess is ready");
    expect(calls.filter((c) => c.key === "POST /auth/register")).toHaveLength(1);
    expect(calls.filter((c) => c.key === "POST /messes")).toHaveLength(2);
  });

  it("sign-in still shows 'Wrong email or password' for a wrong password", async () => {
    installFakeApi({ "GET /auth/me": signedOut, "POST /auth/login": { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "x" } } } } as never);
    await renderRouter(tree, { initialUrl: "/login" });
    await fireEvent.changeText(await screen.findByLabelText("Email"), "a@b.test");
    await fireEvent.changeText(screen.getByLabelText("Password"), "whatever-123");
    await fireEvent.press(screen.getByLabelText("Sign in"));
    await screen.findByText("Wrong email or password.");
  });
});
