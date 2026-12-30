import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ServiceModePanel } from "./ServiceModePanel";

const base = { canManage: true, pending: false, error: null, onChoose: () => undefined };

describe("the student's meal-service choice", () => {
  it("says nothing is chosen yet and that the Kitchen QR is off until it is", () => {
    render(<ServiceModePanel {...base} mode={null} whatsappConfirmed={false} />);
    expect(screen.getByText(/Not chosen yet/)).toBeTruthy();
    expect(screen.getByText(/cannot collect through the Kitchen QR/)).toBeTruthy();
  });

  it("sends the messwala's explicit choice, and nothing before they click", async () => {
    const onChoose = vi.fn();
    render(<ServiceModePanel {...base} onChoose={onChoose} mode={null} whatsappConfirmed={false} />);
    expect(onChoose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Dine-in/ }));
    expect(onChoose).toHaveBeenCalledWith("DINE_IN");
  });

  it("only offers tiffin for a student confirmed on WhatsApp", () => {
    render(<ServiceModePanel {...base} mode={null} whatsappConfirmed />);
    expect((screen.getByRole("button", { name: /Dine-in/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Tiffin/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/can only be a tiffin student/)).toBeTruthy();
  });

  it("shows the current choice, and no buttons to someone who cannot manage students", () => {
    render(<ServiceModePanel {...base} canManage={false} mode="TIFFIN" whatsappConfirmed />);
    expect(screen.getByText("Tiffin")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
