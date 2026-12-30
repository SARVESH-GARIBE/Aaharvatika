import type { StudentSessionResponse } from "@aaharvatika/shared";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TOKEN = `dl_${"a".repeat(43)}`;
const RAVI: StudentSessionResponse = { memberships: [{ membershipId: "m1", messId: "a1", messName: "Annapurna Mess", displayName: "Ravi K" }] };

function world(link: Parameters<ReturnType<typeof mockApi>["on"]>[2]) {
  let signedIn = false;
  const api = mockApi();
  api.on("GET", "/student/me", () => (signedIn ? ok(RAVI) : fail(401, "UNAUTHENTICATED")));
  api.on("POST", "/auth/student/link", async (call) => {
    const reply = typeof link === "function" ? await link(call) : link;
    if ((reply.status ?? 200) < 300) signedIn = true;
    return reply;
  });
  return api;
}

describe("personal dashboard link page", () => {
  it("posts the token from the address once, takes it out of the address bar, and opens the student dashboard", async () => {
    const api = world(() => ok({ ...RAVI, messId: "a1" }));
    renderApp(`/s#${TOKEN}`);
    await waitFor(() => expect(currentUrl()).toContain("/student"));
    const calls = api.callsTo("POST", "/auth/student/link");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).toContain(TOKEN);
    expect(currentUrl()).not.toContain(TOKEN);
  });

  it("a refused link says the same thing whatever the reason, and points to a new link or the code", async () => {
    world(() => fail(401, "INVALID_LINK"));
    renderApp(`/s#${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "This link does not work" })).toBeTruthy();
    expect(screen.getByText(/send/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in with a code instead" })).toBeTruthy();
    expect(currentUrl()).not.toContain(TOKEN);
  });

  it("an address with no token never calls the server", async () => {
    const api = world(() => ok({ ...RAVI, messId: "a1" }));
    renderApp("/s");
    expect(await screen.findByRole("heading", { name: "This link does not work" })).toBeTruthy();
    expect(api.callsTo("POST", "/auth/student/link")).toHaveLength(0);
  });
});
