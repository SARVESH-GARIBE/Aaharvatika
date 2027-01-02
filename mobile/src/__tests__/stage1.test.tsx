import { fireEvent, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { appHref } from "../notifications/links";
import { tree } from "../test/tree";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const types = { "GET /messes/m1/meal-types": { body: { items: [{ id: "t1", name: "Lunch", archived: false }] } } };
const sentBody = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)!.init.body));

describe("notify students", () => {
  const counts = { SEND: 2, REVIEW: 0, COLLECTED: 0, SKIPPED: 0, NOT_ENTITLED: 0, NO_PLAN: 0, MEAL_CANCELLED: 0, OPTED_OUT: 0, NO_WHATSAPP: 0 };
  const preview = { deliveryEnabled: true, activeStudents: 2, counts, students: [{ memberId: "a", studentName: "Ravi", group: "SEND" }], messageText: "Annapurna: kitchen closed early", warnings: [], plansConfigured: true, mealClosed: false, templateConfigured: true, outsideWindow: 0, digest: "d".repeat(64) };

  it("previews the recipients and sends only after confirming", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === "Send")?.onPress?.());
    const { calls } = installFakeApi({ ...me, ...types, "GET /messes/m1/announcements": { body: { deliveryEnabled: true, items: [] } }, "POST /messes/m1/announcements/preview": { body: preview }, "POST /messes/m1/announcements": { status: 201, body: { targetCount: 2 } } });
    await renderRouter(tree, { initialUrl: "/notify" });
    await fireEvent.press(await screen.findByText("General"));
    await fireEvent.changeText(screen.getByLabelText("Message"), "Kitchen closed early");
    await fireEvent.press(screen.getByText("Preview recipients"));
    await fireEvent.press(await screen.findByText("Send to 2"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/announcements")).toBe(true));
    const body = sentBody(calls, "POST /messes/m1/announcements");
    expect(body).toMatchObject({ kind: "GENERAL", date: null, mealTypeId: null, digest: preview.digest });
    alert.mockRestore();
  });
});

describe("meal requests", () => {
  it("approves a waiting request with a note", async () => {
    const list = { requests: [{ id: "r1", kind: "SPECIAL", status: "PENDING_APPROVAL", studentName: "Ravi", date: "2026-12-26", mealName: "Lunch", request: "No onion", note: null, createdAt: "" }], alternatives: [] };
    const { calls } = installFakeApi({ ...me, ...types, "GET /messes/m1/meal-requests": { body: list }, "POST /messes/m1/meal-requests/r1/decision": { body: list } });
    await renderRouter(tree, { initialUrl: "/meal-requests" });
    await fireEvent.changeText(await screen.findByLabelText("Note to the student (optional)"), "Sure");
    await fireEvent.press(screen.getByText("Approve"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/decision"))).toBe(true));
    expect(sentBody(calls, "POST /messes/m1/meal-requests/r1/decision")).toEqual({ approve: true, note: "Sure" });
  });
});

describe("closures", () => {
  const list = { timeZone: "Asia/Kolkata", businessDate: "2026-12-25", from: "", to: "", closures: [], weeklyOffs: [] };

  it("records a holiday for tomorrow, and asks for a reason first", async () => {
    const { calls } = installFakeApi({ ...me, ...types, "GET /messes/m1/closures": { body: list }, "POST /messes/m1/closures": { status: 201, body: { closures: [] } } });
    await renderRouter(tree, { initialUrl: "/closures" });
    await fireEvent.press(await screen.findByText("Close a day or meal"));
    await fireEvent.press(screen.getByText("Record closure"));
    await screen.findByText("Give a reason (at least 3 characters)");
    expect(calls.some((c) => c.key === "POST /messes/m1/closures")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Reason"), "Festival");
    await fireEvent.press(screen.getByText("Record closure"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/closures")).toBe(true));
    expect(sentBody(calls, "POST /messes/m1/closures")).toEqual({ date: "2026-12-26", kind: "HOLIDAY", wholeDay: true, mealTypeIds: [], reason: "Festival" });
  });
});

describe("notifications", () => {
  const item = { id: "n1", kind: "shortage_reported", severity: "WARNING", important: true, title: "Kitchen reported a shortage", body: "Rice", link: "/m/m1/shortages", createdAt: "2026-12-25T06:00:00Z", read: false };

  it("marks all as read for the owner", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/notifications": { body: { items: [item], unread: 1, nextCursor: null } }, "POST /messes/m1/notifications/read": { body: { unread: 0 } } });
    await renderRouter(tree, { initialUrl: "/notifications" });
    await screen.findByText("Kitchen reported a shortage");
    await fireEvent.press(screen.getByText("Mark all as read"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/notifications/read"))).toBe(true));
  });

  it("uses the kitchen's own address", async () => {
    installFakeApi({ "GET /auth/me": { body: kitchenMe }, "GET /kitchen/notifications": { body: { items: [{ ...item, link: "/kitchen/today" }], unread: 1, nextCursor: null } } });
    await renderRouter(tree, { initialUrl: "/kitchen-notifications" });
    await screen.findByText("Kitchen reported a shortage");
  });

  it("opens only screens the app has", () => {
    expect(appHref("/m/m1/meal-requests")).toBe("/meal-requests");
    expect(appHref("/m/m1/billing/accounts/x")).toEqual({ pathname: "/billing/account/[memberId]", params: { memberId: "x", messId: "m1" } });
    expect(appHref("/m/m1/expenses")).toBeNull();
    expect(appHref(null)).toBeNull();
  });
});
