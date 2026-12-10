import { render, screen } from "@testing-library/react";
import { Component, Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { lazyPage, RouteFallback } from "./lazy-page";

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p>Failed to load</p> : this.props.children;
  }
}
const show = (Page: React.ComponentType) =>
  render(
    <Boundary>
      <Suspense fallback={<RouteFallback />}>
        <Page />
      </Suspense>
    </Boundary>,
  );

afterEach(() => sessionStorage.clear());

describe("lazy route screens", () => {
  it("shows the loading state, then the named screen, and clears an earlier reload mark", async () => {
    sessionStorage.setItem("aaharvatika:chunk-reload", "1");
    const Page = lazyPage(async () => ({ Hello: () => <h1>Hello</h1> }), "Hello");
    show(Page);
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(await screen.findByRole("heading", { name: "Hello" })).toBeTruthy();
    expect(sessionStorage.getItem("aaharvatika:chunk-reload")).toBeNull();
  });

  it("after one reload already tried, a missing file is an ordinary error (no reload loop)", async () => {
    sessionStorage.setItem("aaharvatika:chunk-reload", "1");
    const Page = lazyPage(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")) as Promise<{ X: () => null }>, "X");
    show(Page);
    expect(await screen.findByText("Failed to load")).toBeTruthy();
  });
});
