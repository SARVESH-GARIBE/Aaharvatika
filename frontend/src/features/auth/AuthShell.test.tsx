import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const stubMedia = (matches: boolean) =>
  vi.stubGlobal("matchMedia", () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));

describe("sign-in background video", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("plays silently on wide screens and stays mounted across sign-in and sign-up", async () => {
    stubMedia(true);
    mockApi([]);
    const { user } = renderApp("/login");
    const link = await screen.findByRole("link", { name: "Create an account" });
    const video = document.querySelector("video")!;
    expect(video.muted && video.loop && video.autoplay && !video.controls).toBe(true);
    await user.click(link);
    expect(document.querySelector("video")).toBe(video);
  });

  it("is not loaded on small screens or with reduced motion", async () => {
    stubMedia(false);
    mockApi([]);
    renderApp("/login");
    await screen.findByRole("button", { name: "Sign in" });
    expect(document.querySelector("video")).toBeNull();
  });
});
