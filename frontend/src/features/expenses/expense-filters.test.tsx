import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ExpenseFilters } from "./ExpenseFilters";

describe("ExpenseFilters", () => {
  it("sends the vendor once after a pause, trimmed, not once per keystroke", async () => {
    const onChange = vi.fn();
    render(<ExpenseFilters values={{}} onChange={onChange} onClear={() => {}} />);
    await userEvent.type(screen.getByLabelText("Search by shop"), " Ganesh ");
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("vendor", "Ganesh"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("reports category and date changes straight away", async () => {
    const onChange = vi.fn();
    render(<ExpenseFilters values={{}} onChange={onChange} onClear={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Dairy" }));
    expect(onChange).toHaveBeenCalledWith("category", "DAIRY");
    await userEvent.type(screen.getByLabelText("From"), "2026-12-01");
    expect(onChange).toHaveBeenCalledWith("from", "2026-12-01");
  });

  it("offers Clear filters only while something is filtered", async () => {
    const onClear = vi.fn();
    const { rerender } = render(<ExpenseFilters values={{}} onChange={() => {}} onClear={onClear} />);
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    rerender(<ExpenseFilters values={{ category: "DAIRY" }} onChange={() => {}} onClear={onClear} />);
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("follows the address when the vendor is cleared from outside", async () => {
    const { rerender } = render(<ExpenseFilters values={{ vendor: "Ganesh" }} onChange={() => {}} onClear={() => {}} />);
    expect((screen.getByLabelText("Search by shop") as HTMLInputElement).value).toBe("Ganesh");
    rerender(<ExpenseFilters values={{}} onChange={() => {}} onClear={() => {}} />);
    expect((screen.getByLabelText("Search by shop") as HTMLInputElement).value).toBe("");
  });
});
