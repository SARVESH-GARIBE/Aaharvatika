import { fireEvent } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const signedOut = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Sign in" } } };

describe("forgot password (Android)", () => {
  it("is reachable from the sign-in screen, and the student sign-in button is gone", async () => {
    installFakeApi({ "GET /auth/me": signedOut } as never);
    await renderRouter(tree, { initialUrl: "/login" });
    expect(screen.queryByText("I am a student")).toBeNull();
    await fireEvent.press(await screen.findByLabelText("Forgot password?"));
    await screen.findByText("Reset your password.");
  });

  it("asks for a link and gives the same answer for any address", async () => {
    const { calls } = installFakeApi({
      "GET /auth/me": signedOut,
      "GET /auth/password/reset-availability": { body: { available: true } },
      "POST /auth/password/forgot": { status: 202, body: { delivered: true } },
    } as never);
    await renderRouter(tree, { initialUrl: "/forgot-password" });
    await fireEvent.changeText(await screen.findByLabelText("Email"), "Anyone@Example.com");
    await fireEvent.press(screen.getByLabelText("Send reset link"));
    await screen.findByText("Check your email");
    expect(screen.getByText(/If Anyone@Example.com belongs to an Aaharvatika account/)).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /auth/password/forgot")?.init.body))).toEqual({ email: "anyone@example.com" });
  });

  it("does not pretend when the server cannot send email", async () => {
    installFakeApi({ "GET /auth/me": signedOut, "GET /auth/password/reset-availability": { body: { available: false } } } as never);
    await renderRouter(tree, { initialUrl: "/forgot-password" });
    await screen.findByText(/not set up on this server/);
  });

  it("checks the address before calling the server", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": signedOut, "GET /auth/password/reset-availability": { body: { available: true } } } as never);
    await renderRouter(tree, { initialUrl: "/forgot-password" });
    await fireEvent.changeText(await screen.findByLabelText("Email"), "not-an-email");
    await fireEvent.press(screen.getByLabelText("Send reset link"));
    await screen.findByText("Enter the email address of your account.");
    expect(calls.some((c) => c.key === "POST /auth/password/forgot")).toBe(false);
  });
});
