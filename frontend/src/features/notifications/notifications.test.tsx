import type { NotificationListResponse, NotificationView } from "@aaharvatika/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";
import { badgeText } from "./NotificationBell";
import { notificationTime } from "./notification-time";

const LIST = `/messes/${MESS_A}/notifications`;
const n = (o: Partial<NotificationView> = {}): NotificationView => ({
  id: "0190ffff-0000-7000-8000-000000000001",
  kind: "closure_created",
  severity: "WARNING",
  important: true,
  title: "Holiday: Fri, 25 Dec",
  body: "Whole day — Christmas",
  link: `/m/${MESS_A}/closures`,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  read: false,
  ...o,
});
const page = (items: NotificationView[], o: Partial<NotificationListResponse> = {}): NotificationListResponse => ({
  items,
  unread: items.filter((x) => !x.read).length,
  nextCursor: null,
  ...o,
});
const P1 = n({ id: "0190ffff-0000-7000-8000-000000000001" });
const P2 = n({ id: "0190ffff-0000-7000-8000-000000000002", kind: "payment", severity: "SUCCESS", important: false, title: "Payment received", body: "₹1,500.00 from Ravi Kumar (upi)", link: `/m/${MESS_A}/billing/accounts/x`, read: true });

/** A stand-in for the browser's EventSource, so a test can push a server event. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data = "") {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data }));
  }
}

afterEach(() => {
  FakeEventSource.last = null;
});

describe("notifications", () => {
  it("the bell shows the unread count; opening one marks it read and goes to its page", async () => {
    const api = signedIn();
    let items = [P1, P2];
    api.on("GET", LIST, () => ok(page(items)));
    api.on("POST", `${LIST}/read`, (call) => {
      const ids = (call.body as { ids?: string[] }).ids ?? items.map((x) => x.id);
      items = items.map((x) => (ids.includes(x.id) ? { ...x, read: true } : x));
      return ok({ unread: items.filter((x) => !x.read).length });
    });
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const bell = await screen.findByRole("button", { name: "Notifications, 1 unread" });
    await user.click(bell);
    const panel = screen.getByRole("dialog", { name: "Notifications" });
    expect(panel.textContent).toContain("Holiday: Fri, 25 Dec");
    expect(panel.textContent).toContain("5 min ago");
    expect(within(panel).getAllByRole("img", { name: "Unread" })).toHaveLength(1);

    await user.click(within(panel).getByRole("button", { name: /Holiday: Fri, 25 Dec/ }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/closures`));
    expect(api.callsTo("POST", `${LIST}/read`)[0]?.body).toEqual({ ids: [P1.id] });
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeTruthy(); // no unread left
    expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull();
  });

  it("mark all as read clears the badge; the centre filters unread and loads older ones", async () => {
    const api = signedIn();
    const older = n({ id: "0190ffff-0000-7000-8000-000000000003", title: "Menus published", severity: "SUCCESS", important: false, read: true, createdAt: "2026-11-02T09:15:00.000Z" });
    api.on("GET", LIST, (call) => ok(call.query["before"] === "c1" ? page([older], { unread: 1 }) : page([P1, P2], { nextCursor: "c1" })));
    api.on("POST", `${LIST}/read`, ok({ unread: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/notifications`);
    expect(await screen.findByRole("heading", { name: "Notifications", level: 1 })).toBeTruthy();
    await screen.findByText("Payment received");

    await user.click(screen.getByRole("button", { name: "Unread (1)" }));
    expect(screen.queryByText("Payment received")).toBeNull();
    expect(screen.getByText("Holiday: Fri, 25 Dec")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "All" }));

    await user.click(screen.getByRole("button", { name: "Load older" }));
    expect(await screen.findByText("Menus published")).toBeTruthy();
    expect(api.callsTo("GET", LIST).some((c) => c.query["before"] === "c1")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(api.callsTo("POST", `${LIST}/read`)[0]?.body).toEqual({ all: true }));
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unread (0)" })).toBeTruthy();
    expect(screen.queryAllByRole("img", { name: "Unread" })).toHaveLength(0);
  });

  it("a live important notification refreshes the list and pops a toast that opens it; ordinary ones only update the badge", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn();
    let items: NotificationView[] = [];
    api.on("GET", LIST, () => ok(page(items)));
    api.on("POST", `${LIST}/read`, ok({ unread: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    await screen.findByRole("button", { name: "Notifications" });
    await waitFor(() => expect(FakeEventSource.last?.url).toBe(`/api/v1${LIST}/stream`));

    items = [P2];
    act(() => FakeEventSource.last!.emit("notification", JSON.stringify({ id: P2.id })));
    await waitFor(() => expect(api.callsTo("GET", LIST).length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull(); // not important: no toast

    items = [P1, P2];
    act(() => FakeEventSource.last!.emit("notification", JSON.stringify({ id: P1.id })));
    expect(await screen.findByRole("button", { name: "Notifications, 1 unread" })).toBeTruthy();
    const toast = (await screen.findByRole("button", { name: "Open" })).closest("[role=status]") as HTMLElement;
    expect(toast.textContent).toContain("Holiday: Fri, 25 Dec: Whole day — Christmas");
    await user.click(within(toast).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/closures`));
    expect(api.callsTo("POST", `${LIST}/read`)[0]?.body).toEqual({ ids: [P1.id] });

    // The same event again (e.g. after a reconnect) does not toast twice.
    act(() => FakeEventSource.last!.emit("notification", JSON.stringify({ id: P1.id })));
    await waitFor(() => expect(api.callsTo("GET", LIST).length).toBeGreaterThan(3));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("refreshes after a dropped stream reconnects, on a server resync, and when the tab is shown again", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn();
    let items: NotificationView[] = [];
    api.on("GET", LIST, () => ok(page(items)));
    renderApp(`/m/${MESS_A}/today`);
    await screen.findByRole("button", { name: "Notifications" });
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    const reads = () => api.callsTo("GET", LIST).length;

    // A first open is not a reconnect: no extra read.
    const before = reads();
    act(() => FakeEventSource.last!.emit("open"));
    expect(reads()).toBe(before);

    items = [P1];
    act(() => {
      FakeEventSource.last!.emit("error");
      FakeEventSource.last!.emit("open");
    });
    expect(await screen.findByRole("button", { name: "Notifications, 1 unread" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull(); // catching up does not pop toasts

    items = [P1, n({ id: "0190ffff-0000-7000-8000-000000000009" })];
    act(() => FakeEventSource.last!.emit("resync"));
    expect(await screen.findByRole("button", { name: "Notifications, 2 unread" })).toBeTruthy();

    // Without live delivery (e.g. behind a pooler), returning to the tab re-reads the list (once older than staleTime).
    items = [];
    const beforeFocus = reads();
    act(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))); // the tab is shown again
    await waitFor(() => expect(reads()).toBeGreaterThan(beforeFocus));
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeTruthy();
  });

  it("kitchen staff use the kitchen path (no mess id) for the bell and their centre", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn([membership({ messId: MESS_K, role: "KITCHEN_STAFF", messName: "Kitchen Mess" })]);
    api.on("GET", "/kitchen/notifications", ok(page([n({ link: "/kitchen/menu" })])));
    const { user } = renderApp("/kitchen/notifications");
    expect(await screen.findByRole("heading", { name: "Notifications", level: 1 })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Notifications, 1 unread" })).toBeTruthy();
    await waitFor(() => expect(FakeEventSource.last?.url).toBe("/api/v1/kitchen/notifications/stream"));
    await user.click(screen.getAllByRole("button", { name: /Holiday: Fri, 25 Dec/ })[0]!);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(JSON.stringify(api.calls)).not.toContain(MESS_K);
  });

  describe("kitchen staff: Kitchen QR notification → Kitchen QR page", () => {
    const qrNote = n({ id: "0190ffff-0000-7000-8000-0000000000aa", kind: "kitchen_qr_shared", severity: "INFO", important: true, title: "Kitchen QR ready", body: "Your Messwala has generated a Kitchen QR. Open it to view and print.", link: "/kitchen/qr" });
    const kitchenWorld = (items: NotificationView[]) => {
      vi.stubGlobal("EventSource", FakeEventSource);
      const api = signedIn([membership({ messId: MESS_K, role: "KITCHEN_STAFF", messName: "Kitchen Mess" })]);
      api.on("GET", "/kitchen/notifications", ok(page(items)));
      api.on("POST", "/kitchen/notifications/read", ok({ unread: 0 }));
      api.on("GET", "/kitchen/kitchen-qr", ok({ messName: "Kitchen Mess", qr: { id: "q1", token: "AbCdEfGhIjKlMnOpQrStUv", createdAt: "2027-01-05T00:00:00Z" } }));
      return api;
    };

    it("tapping it in the bell, from another kitchen page, marks it read and opens the QR", async () => {
      const api = kitchenWorld([qrNote]);
      const { user } = renderApp("/kitchen/collect");
      await user.click(await screen.findByRole("button", { name: "Notifications, 1 unread" }));
      await user.click(within(screen.getByRole("dialog", { name: "Notifications" })).getByRole("button", { name: /Kitchen QR ready/ }));
      await waitFor(() => expect(currentUrl()).toBe("/kitchen/qr"));
      expect(await screen.findByAltText("Kitchen QR code for Kitchen Mess")).toBeTruthy();
      expect(api.callsTo("POST", "/kitchen/notifications/read")[0]?.body).toEqual({ ids: [qrNote.id] });
      expect(JSON.stringify(api.calls)).not.toContain(MESS_K); // the kitchen path never carries a mess id
    });

    it("tapping it in the notification centre, opened cold, goes to the same QR page", async () => {
      kitchenWorld([qrNote]);
      const { user } = renderApp("/kitchen/notifications");
      await screen.findByRole("heading", { name: "Notifications", level: 1 });
      await user.click((await screen.findAllByRole("button", { name: /Kitchen QR ready/ }))[0]!);
      await waitFor(() => expect(currentUrl()).toBe("/kitchen/qr"));
      expect(await screen.findByAltText("Kitchen QR code for Kitchen Mess")).toBeTruthy();
    });
  });

  it("formats counts and times compactly", () => {
    expect([badgeText(3), badgeText(100)]).toEqual(["3", "99+"]);
    const now = new Date(2026, 11, 10, 15, 0);
    expect(notificationTime(new Date(2026, 11, 10, 14, 59, 30).toISOString(), now)).toBe("just now");
    expect(notificationTime(new Date(2026, 11, 10, 12, 0).toISOString(), now)).toBe("3 h ago");
    expect(notificationTime(new Date(2026, 11, 9, 9, 5).toISOString(), now)).toBe("Yesterday, 09:05");
    expect(notificationTime(new Date(2025, 10, 2, 9, 5).toISOString(), now)).toBe("2 Nov 2025, 09:05");
  });
});
