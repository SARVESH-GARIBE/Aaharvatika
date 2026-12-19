import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CustomRange, validateRange } from "./CustomRange";

const TODAY = "2026-12-18";

describe("validateRange (the server's own rules)", () => {
  it("accepts a normal range and a full year", () => {
    expect(validateRange("2026-12-01", "2026-12-18", TODAY)).toBeNull();
    expect(validateRange("2025-12-18", "2026-12-18", TODAY)).toBeNull(); // 366 days
  });
  it("refuses an empty, reversed, future or over-long range", () => {
    expect(validateRange("", "2026-12-18", TODAY)).toBe("Choose both dates.");
    expect(validateRange("2026-12-10", "2026-12-01", TODAY)).toContain("must not be after");
    expect(validateRange("2026-12-01", "2026-12-19", TODAY)).toContain("after today");
    expect(validateRange("2025-12-17", "2026-12-18", TODAY)).toBe("Choose at most 366 days.");
  });
});

describe("CustomRange", () => {
  it("starts on the range shown, applies a changed valid range without a granularity", async () => {
    const onApply = vi.fn();
    render(<CustomRange from="2026-11-19" to="2026-12-18" today={TODAY} onApply={onApply} />);
    const apply = screen.getByRole("button", { name: "Apply range" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true); // nothing changed yet
    await userEvent.clear(screen.getByLabelText("From"));
    await userEvent.type(screen.getByLabelText("From"), "2026-12-01");
    expect(apply.disabled).toBe(false);
    await userEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ from: "2026-12-01", to: "2026-12-18" });
  });

  it("explains a bad range and does not apply it", async () => {
    const onApply = vi.fn();
    render(<CustomRange from="2026-11-19" to="2026-12-18" today={TODAY} onApply={onApply} />);
    await userEvent.clear(screen.getByLabelText("To"));
    await userEvent.type(screen.getByLabelText("To"), "2026-11-01");
    expect(screen.getByRole("alert").textContent).toContain("must not be after");
    expect((screen.getByRole("button", { name: "Apply range" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
  });
});
