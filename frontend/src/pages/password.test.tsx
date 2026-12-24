import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../test/fake-api";
import { currentUrl, renderApp } from "../test/render";

const signedOut = { method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") };
const available = (yes: boolean) => ({ method: "GET", path: "/auth/password/reset-availability", respond: () => ok({ available: yes }) });
const TOKEN = "t".repeat(43);

describe("from the sign-in page", () => {
  it("Forgot Password? opens recovery and Create Account opens registration", async () => {
    mockApi([signedOut, available(true)]);
    const first = renderApp("/login");
    await first.user.click(await screen.findByRole("link", { name: "Forgot Password?" }));
    expect(await screen.findByRole("heading", { name: "Forgot your password?" })).toBeTruthy();
    expect(currentUrl()).toBe("/forgot-password");

    await first.user.click(screen.getByRole("link", { name: "Back to sign in" }));
    await first.user.click(await screen.findByRole("link", { name: "Create an account" }));
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeTruthy();
    expect(currentUrl()).toBe("/signup");
  });
});

describe("asking for a reset link", () => {
  const ask = async (user: ReturnType<typeof renderApp>["user"]) => {
    await user.type(await screen.findByLabelText("Email"), " Asha@Example.com ");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
  };

  it("sends the email address and confirms without saying whether the account exists", async () => {
    const api = mockApi([signedOut, available(true), { method: "POST", path: "/auth/password/forgot", respond: () => ok({ delivered: true }) }]);
    const { user } = renderApp("/forgot-password");
    await ask(user);
    expect(await screen.findByText(/If an account exists for asha@example.com/)).toBeTruthy();
    expect(api.callsTo("POST", "/auth/password/forgot")[0]?.body).toEqual({ email: "asha@example.com" });
  });

  it("does not offer to send anything when email is not set up", async () => {
    mockApi([signedOut, available(false)]);
    renderApp("/forgot-password");
    expect(await screen.findByText("Reset by email is not available yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send reset link" })).toBeNull();
  });

  it("says no email was sent with the development sender", async () => {
    mockApi([signedOut, available(true), { method: "POST", path: "/auth/password/forgot", respond: () => ok({ delivered: false }) }]);
    const { user } = renderApp("/forgot-password");
    await ask(user);
    expect(await screen.findByText("Development mode: no email was sent")).toBeTruthy();
    expect(screen.queryByText("Check your email")).toBeNull();
  });

  it("shows a failure when the email could not be sent", async () => {
    mockApi([signedOut, available(true), { method: "POST", path: "/auth/password/forgot", respond: () => fail(503, "RESET_EMAIL_FAILED") }]);
    const { user } = renderApp("/forgot-password");
    await ask(user);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be sent");
  });
});

describe("setting the new password", () => {
  const fill = async (user: ReturnType<typeof renderApp>["user"], a: string, b: string) => {
    await user.type(await screen.findByLabelText("New password"), a);
    await user.type(screen.getByLabelText("Confirm password"), b);
    await user.click(screen.getByRole("button", { name: "Save new password" }));
  };

  it("sends the token from the link, then offers to sign in", async () => {
    const api = mockApi([signedOut, { method: "POST", path: "/auth/password/reset", respond: () => ok(undefined) }]);
    const { user } = renderApp(`/reset-password#${TOKEN}`);
    await fill(user, "a brand new password", "a brand new password");
    expect(await screen.findByRole("heading", { name: "Password changed" })).toBeTruthy();
    expect(api.callsTo("POST", "/auth/password/reset")[0]?.body).toEqual({ token: TOKEN, newPassword: "a brand new password" });
  });

  it("checks the passwords before sending, and reports a used or expired link", async () => {
    const api = mockApi([signedOut, { method: "POST", path: "/auth/password/reset", respond: () => fail(400, "RESET_LINK_INVALID") }]);
    const { user } = renderApp(`/reset-password#${TOKEN}`);
    await fill(user, "a brand new password", "something different!");
    expect((await screen.findByRole("alert")).textContent).toContain("do not match");
    expect(api.callsTo("POST", "/auth/password/reset")).toHaveLength(0);

    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(screen.getByLabelText("Confirm password"), "a brand new password");
    await user.click(screen.getByRole("button", { name: "Save new password" }));
    expect(await screen.findByText(/expired or was already used/)).toBeTruthy();
  });
});
