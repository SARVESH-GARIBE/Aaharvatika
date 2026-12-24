import { formatDay, formatPaise, formatPhone } from "../lib/format";
import { balanceKind, emptyListMessage } from "./view";

describe("formatPaise", () => {
  it.each([
    [0, "₹0"],
    [150000, "₹1,500"],
    [12345678, "₹1,23,456.78"],
    [99, "₹0.99"],
    [-250000, "−₹2,500"],
  ])("%i → %s", (p, out) => expect(formatPaise(p)).toBe(out));
});

describe("formatters", () => {
  it("phone", () => {
    expect(formatPhone("+919876543210")).toBe("+91 98765 43210");
    expect(formatPhone("12345")).toBe("12345");
  });
  it("plain business dates are not shifted", () => expect(formatDay("2026-12-01")).toBe("1 Dec 2026"));
  it("unparseable stays as is", () => expect(formatDay("later")).toBe("later"));
});

describe("view helpers", () => {
  it("balance kind follows the ledger sign", () => {
    expect(balanceKind(100)).toBe("due");
    expect(balanceKind(-100)).toBe("credit");
    expect(balanceKind(0)).toBe("settled");
  });
  it("empty messages", () => {
    expect(emptyListMessage("ravi", "active")).toBe("No students match “ravi”.");
    expect(emptyListMessage("", "inactive")).toBe("No deactivated students.");
  });
});
