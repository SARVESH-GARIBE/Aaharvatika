import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const M = `/messes/${MESS_A}`;
const batch = (over: object) => ({ id: "b1", itemId: "i1", itemName: "Curd", unit: "KG", quantity: "5", inStock: "3", receivedOn: "2026-12-01", expiresOn: "2026-12-10", state: "EXPIRED", ...over });

describe("expiry reminders", () => {
  it("lists expired and expiring batches; discarding sends the quantity still in stock and a reason", async () => {
    const api = signedIn();
    api.on("GET", `${M}/inventory/items`, ok({ businessDate: "2026-12-14", timeZone: "Asia/Kolkata", items: [], lowCount: 0 }));
    api.on("GET", `${M}/inventory/movements`, ok({ items: [], nextCursor: null }));
    api.on("GET", `${M}/inventory/batches`, ok({ businessDate: "2026-12-14", items: [batch({}), batch({ id: "b2", itemName: "Milk", state: "EXPIRING" }), batch({ id: "b3", state: "LATER" })] }));
    api.on("POST", `${M}/inventory/batches/b1/discard`, { status: 204 } as never);
    const { user } = renderApp(`/m/${MESS_A}/inventory`);
    const expired = await screen.findByRole("list", { name: "Expired" });
    expect(screen.getByRole("list", { name: "Expiring soon" }).textContent).toContain("Milk");
    await user.click(within(expired).getByRole("button", { name: "Discard Curd batch" }));
    await user.click(within(expired).getByRole("button", { name: "Record wastage" }));
    await waitFor(() => expect(api.callsTo("POST", `${M}/inventory/batches/b1/discard`)[0]?.body).toEqual({ quantity: "3", reason: "Expired" }));
  });
});

describe("shortage notices", () => {
  it("says WhatsApp is off and who to tell in person", async () => {
    const api = signedIn();
    const shortage = {
      id: "s1", date: "2026-12-14", mealTypeId: "m", mealName: "Lunch", itemNames: ["Dal"], status: "AUTHORIZED", reportedByName: "Kitchen", reportedAt: "2026-12-14T07:00:00.000Z",
      decidedByName: "Owner", decidedAt: "2026-12-14T07:01:00.000Z", targetCount: 1, notices: { QUEUED: 1, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, CANCELLED: 0 },
    };
    api.on("GET", `${M}/shortages`, ok({ deliveryEnabled: false, date: "2026-12-14", timeZone: "Asia/Kolkata", items: [shortage] }));
    api.on("GET", `${M}/shortages/s1/recipients`, ok({ deliveryEnabled: false, waiting: 0, students: [{ memberId: "p1", studentName: "Priya", reason: "DELIVERY_OFF" }] }));
    renderApp(`/m/${MESS_A}/shortages`);
    expect(await screen.findByText("WhatsApp is switched off")).toBeTruthy();
    const list = await screen.findByRole("list", { name: "Tell in person" });
    expect(list.textContent).toContain("Priya");
    expect(list.textContent).toContain("WhatsApp is off");
  });
});
