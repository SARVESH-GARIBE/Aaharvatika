import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import { HeaderSearch } from "./HeaderSearch";

const BASE = "/m/abc";
const Where = () => {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
};
const at = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <HeaderSearch base={BASE} />
      <Where />
    </MemoryRouter>,
  );

describe("HeaderSearch", () => {
  it("opens the students list filtered by what was typed, trimmed and encoded", async () => {
    at(`${BASE}/today`);
    await userEvent.type(screen.getByRole("searchbox", { name: /find a student/i }), "  ravi k {Enter}");
    expect(screen.getByTestId("where").textContent).toBe(`${BASE}/students?q=ravi%20k`);
  });

  it("does nothing for an empty search", async () => {
    at(`${BASE}/today`);
    await userEvent.type(screen.getByRole("searchbox"), "   {Enter}");
    expect(screen.getByTestId("where").textContent).toBe(`${BASE}/today`);
  });

  it("is not shown on the students list, which has its own search", () => {
    at(`${BASE}/students`);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});
