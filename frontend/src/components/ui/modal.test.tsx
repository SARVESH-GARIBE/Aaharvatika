import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";

describe("Modal", () => {
  it("is a labelled dialog with a visible close button that calls onClose", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Add a student" onClose={onClose}>
        <input aria-label="Name" />
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Add a student" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("starts focus in the content, not on the close button; Escape closes", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Question" onClose={onClose}>
        <button type="button">Yes</button>
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Yes" }));
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot be dismissed while busy: close button disabled, Escape ignored", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Saving" onClose={onClose} busy>
        <p>Working…</p>
      </Modal>,
    );
    expect((screen.getByRole("button", { name: "Close dialog" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps Tab inside the dialog, wrapping from the last control to the first", async () => {
    render(
      <Modal title="Question" onClose={() => {}}>
        <button type="button">Yes</button>
      </Modal>,
    );
    const yes = screen.getByRole("button", { name: "Yes" });
    expect(document.activeElement).toBe(yes);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close dialog" }));
    await userEvent.tab();
    expect(document.activeElement).toBe(yes);
  });
});
