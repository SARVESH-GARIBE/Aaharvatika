import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockApi } from "../../test/fake-api";
import { renderApp } from "../../test/render";

describe("sign-in frame", () => {
  it("shows the thali and keeps it mounted across sign-in and sign-up", async () => {
    mockApi([]);
    const { user } = renderApp("/login");
    const link = await screen.findByRole("link", { name: "Create an account" });
    const plates = [...document.querySelectorAll("main img")];
    expect(plates.length).toBeGreaterThan(0);
    expect(plates.every((img) => img.getAttribute("src")?.endsWith("/images/website/login-thali.webp"))).toBe(true);
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeTruthy();
    expect(document.querySelector("main img")).toBe(plates[0]);
  });

  it("no longer loads the background video", async () => {
    mockApi([]);
    renderApp("/login");
    await screen.findByRole("button", { name: "Sign In" });
    expect(document.querySelector("video")).toBeNull();
  });
});
