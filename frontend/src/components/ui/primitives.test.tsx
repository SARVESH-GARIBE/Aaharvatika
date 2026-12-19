import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Menu } from "./Menu";
import { Modal } from "./Modal";
import { SearchableSelect } from "./SearchableSelect";
import { Tabs } from "./Tabs";

function Harness({ onChange = () => {} }: { onChange?: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <>
      <label htmlFor="city">City</label>
      <SearchableSelect id="city" value={v} onChange={(x) => (setV(x), onChange(x))} options={["Mumbai", "Pune", "Nagpur", "Nashik"]} placeholder="Choose a city" />
    </>
  );
}

describe("SearchableSelect", () => {
  it("narrows the list as you type and chooses with Enter", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const box = screen.getByLabelText("City");
    await userEvent.click(box);
    expect(screen.getAllByRole("option")).toHaveLength(4);
    await userEvent.keyboard("na");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Nagpur", "Nashik"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("Nashik");
    expect((box as HTMLInputElement).value).toBe("Nashik");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("chooses with the mouse, says when nothing matches, and Escape closes", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByLabelText("City"));
    await userEvent.click(screen.getByRole("option", { name: "Pune" }));
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Pune");
    await userEvent.click(screen.getByLabelText("City"));
    await userEvent.keyboard("zzz");
    expect(screen.getByText("No matches")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Pune");
  });
});

describe("Menu", () => {
  it("opens with the keyboard, moves with arrows, runs the item and returns focus", async () => {
    const a = vi.fn();
    const b = vi.fn();
    render(<Menu label="Actions for Asha" items={[{ label: "Edit", onSelect: a }, { label: "Remove", onSelect: b, danger: true }]} />);
    const trigger = screen.getByRole("button", { name: "Actions for Asha" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Edit" }));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Escape closes it and gives focus back to the trigger without closing a dialog around it", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Student" onClose={onClose}>
        <Menu label="More" items={[{ label: "Edit", onSelect: () => {} }]} />
      </Modal>,
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not run a disabled item", async () => {
    const run = vi.fn();
    render(<Menu label="More" items={[{ label: "Edit", onSelect: run, disabled: true }, { label: "Copy", onSelect: () => {} }]} />);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect((screen.getByRole("menuitem", { name: "Edit" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Copy" }));
  });
});

describe("Tabs", () => {
  const tabs = [
    { id: "a", label: "Overview", content: <p>Overview body</p> },
    { id: "b", label: "History", content: <p>History body</p> },
  ];

  it("shows one panel, switches by click and by arrow keys", async () => {
    render(<Tabs label="Student" tabs={tabs} />);
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("History body")).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(within(screen.getByRole("tabpanel")).getByText("History body")).toBeTruthy();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Overview" }));
  });

  it("can be controlled", async () => {
    const onChange = vi.fn();
    render(<Tabs label="Student" tabs={tabs} value="a" onChange={onChange} />);
    await userEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.getByText("Overview body")).toBeTruthy();
  });
});

describe("Modal drawer variant", () => {
  it("is still a labelled modal dialog that Escape closes", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Details" variant="drawer" onClose={onClose}>
        <button type="button">Go</button>
      </Modal>,
    );
    expect(screen.getByRole("dialog", { name: "Details" }).className).toContain("h-full");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
