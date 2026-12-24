import { act, fireEvent, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { Keyboard } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { useMessToday } from "../today/today.queries";
import { overlapOf, useKeyboardOverlap } from "../ui/keyboard";

afterEach(() => jest.useRealTimers());

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const fail = { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } };
const ID = "11111111-1111-4111-8111-111111111111";
const student = (id: string, name: string) => ({ id, name, phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: false, whatsappConfirmedAt: null, enrolledAt: "2026-12-01T10:00:00Z", deactivatedAt: null, wrongNumberAt: null, replacesStudentId: null, replacedByStudentId: null });

describe("stale data: Students", () => {
  it("keeps the loaded rows, says they are earlier data, and retries", async () => {
    let failNext = false;
    installFakeApi({
      ...me,
      "GET /messes/m1/students": ({ url }) => {
        const offset = Number(new URL(url).searchParams.get("offset"));
        if (offset > 0 && failNext) return fail;
        return { body: { items: offset === 0 ? [student(ID, "Ravi Kumar")] : [student("2", "Asha Rao")], total: 30, limit: 25, offset } };
      },
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await screen.findByText("Ravi Kumar");
    failNext = true;
    await fireEvent.press(await screen.findByLabelText("Load more"));
    await screen.findByLabelText("Showing earlier data");
    expect(screen.getByText("Ravi Kumar")).toBeTruthy(); // cached rows stay visible
    failNext = false;
    await fireEvent.press(screen.getByLabelText("Retry refresh"));
    await screen.findByText("Asha Rao");
    await waitFor(() => expect(screen.queryByLabelText("Showing earlier data")).toBeNull());
  });

  it("a failed filter change does not show the previous filter's rows as the new list", async () => {
    installFakeApi({
      ...me,
      "GET /messes/m1/students": ({ url }) => (url.includes("status=inactive") ? fail : { body: { items: [student(ID, "Ravi Kumar")], total: 1, limit: 25, offset: 0 } }),
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await screen.findByText("Ravi Kumar");
    await fireEvent.press(screen.getByLabelText("Show Deactivated"));
    await screen.findByText("Could not load students");
    expect(screen.queryByText("Ravi Kumar")).toBeNull();
  });
});

describe("stale data: Billing", () => {
  const accounts = { body: { accounts: [{ memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 250000 }], totals: { duePaise: 250000, creditPaise: 0 } } };
  it("keeps balances after a failed refresh, shows the notice, and retries", async () => {
    let failing = false;
    installFakeApi({
      ...me,
      "GET /messes/m1/billing/payments/today": { body: { businessDate: "2026-12-17", timeZone: "Asia/Kolkata", payments: { count: 0, amountPaise: 0 }, refunds: { count: 0, amountPaise: 0 } } },
      "GET /messes/m1/billing/accounts": () => (failing ? fail : accounts),
    });
    await renderRouter(tree, { initialUrl: "/billing" });
    await screen.findByText("Ravi Kumar");
    failing = true;
    await act(async () => screen.getByTestId("billing-list").props.refreshControl.props.onRefresh());
    await screen.findByLabelText("Showing earlier data");
    expect(screen.getByText("Ravi Kumar")).toBeTruthy();
    expect(screen.getByLabelText("Outstanding ₹2,500")).toBeTruthy();
    failing = false;
    await fireEvent.press(screen.getByLabelText("Retry refresh"));
    await waitFor(() => expect(screen.queryByLabelText("Showing earlier data")).toBeNull());
  });
});

describe("Today polling", () => {
  const wrapper = (client: QueryClient) => ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const today = { body: { mess: { id: "m1", name: "A" }, now: "", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: false, meals: [], attention: [] } };

  it("polls every 60 s only while Today is the active screen, and refreshes once when it comes back", async () => {
    jest.useFakeTimers();
    const { calls } = installFakeApi({ "GET /messes/m1/today": today });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    const todayCalls = () => calls.filter((c) => c.key === "GET /messes/m1/today").length;
    const { rerender } = await renderHook(({ active }: { active: boolean }) => useMessToday("m1", active), { wrapper: wrapper(client), initialProps: { active: true } });
    await act(async () => jest.advanceTimersByTimeAsync(10));
    expect(todayCalls()).toBe(1);
    await act(async () => jest.advanceTimersByTimeAsync(60_000));
    expect(todayCalls()).toBe(2);

    await rerender({ active: false }); // another tab is open
    await act(async () => jest.advanceTimersByTimeAsync(5 * 60_000));
    expect(todayCalls()).toBe(2); // no polling in the background of the tabs

    await rerender({ active: true }); // back on Today: data is older than the stale time → exactly one refresh
    await act(async () => jest.advanceTimersByTimeAsync(10));
    expect(todayCalls()).toBe(3);
    await act(async () => jest.advanceTimersByTimeAsync(60_000));
    expect(todayCalls()).toBe(4); // polling resumed
    jest.useRealTimers();
  });

  it("does not refetch on return when the data is still fresh", async () => {
    jest.useFakeTimers();
    const { calls } = installFakeApi({ "GET /messes/m1/today": today });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    const { rerender } = await renderHook(({ active }: { active: boolean }) => useMessToday("m1", active), { wrapper: wrapper(client), initialProps: { active: true } });
    await act(async () => jest.advanceTimersByTimeAsync(10));
    await rerender({ active: false });
    await rerender({ active: true });
    await act(async () => jest.advanceTimersByTimeAsync(10));
    expect(calls.filter((c) => c.key === "GET /messes/m1/today").length).toBe(1);
    jest.useRealTimers();
  });
});

describe("keyboard-aware sheets", () => {
  it("counts only the part of the window the keyboard covers", () => {
    expect(overlapOf(null, 800)).toBe(0);
    expect(overlapOf(500, 800)).toBe(300);
    expect(overlapOf(800, 800)).toBe(0); // window already shrank for the keyboard: nothing counted twice
    expect(overlapOf(900, 800)).toBe(0);
  });

  it("follows the keyboard opening and closing", async () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    const spy = jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, fn: (e: unknown) => void) => {
      handlers[name] = fn;
      return { remove: () => undefined };
    }) as never);
    const { result } = await renderHook(() => useKeyboardOverlap());
    expect(result.current.overlap).toBe(0);
    await act(async () => handlers["keyboardDidShow"]!({ endCoordinates: { screenY: result.current.windowHeight - 300, height: 300 } }));
    expect(result.current.overlap).toBe(300);
    await act(async () => handlers["keyboardDidHide"]!({}));
    expect(result.current.overlap).toBe(0);
    spy.mockRestore();
  });
});

describe("sheets cannot be abandoned while saving", () => {
  const ACC = `/messes/m1/billing/accounts/${ID}`;
  const payment = { id: "p1", memberId: ID, amountPaise: 150000, method: "UPI", reference: null, receivedOn: "2026-12-05", possibleDuplicateOf: null, entryId: "e-pay", reversed: false, reversalEntryId: null, refundedPaise: 0, recordedBy: "u1", createdAt: "2026-12-05T10:00:00Z", refundablePaise: 0 };
  const acct = { body: { account: { memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 250000 }, duePaise: 250000, creditPaise: 0, entries: [], payments: [payment], refunds: [] } };
  const todayPay = { body: { businessDate: "2026-12-17", timeZone: "Asia/Kolkata", payments: { count: 0, amountPaise: 0 }, refunds: { count: 0, amountPaise: 0 } } };
  const requestClose = () => fireEvent(screen.getByTestId("sheet-modal"), "requestClose");

  it("record payment: back closes it when idle, keeps typed values while saving, and Cancel is off", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    installFakeApi({
      ...me,
      "GET /messes/m1/billing/payments/today": todayPay,
      [`GET ${ACC}`]: acct,
      [`POST ${ACC}/payments/check`]: { body: { matches: [] } },
      [`POST ${ACC}/payments`]: { status: 201, body: { payment: { ...payment, amountPaise: 250000 }, entry: {} } },
    } as never);
    // Hold the save request open, as a slow connection would.
    const answer = globalThis.fetch;
    globalThis.fetch = ((u: unknown, i?: RequestInit) => (String(u).endsWith("/payments") && i?.method === "POST" ? gate.then(() => answer(u as never, i)) : answer(u as never, i))) as typeof fetch;
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Record payment"));
    await fireEvent.changeText(await screen.findByLabelText("Amount (₹)"), "2500");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await waitFor(() => expect(screen.getByLabelText("Cancel").props.accessibilityState?.disabled ?? screen.getByLabelText("Cancel").props.disabled).toBeTruthy());
    await requestClose(); // hardware back while saving: ignored
    expect(screen.getByLabelText("Amount (₹)").props.value).toBe("2500");
    await act(async () => release());
    await screen.findByText("Payment of ₹2,500 recorded.");
  });

  it("record payment: hardware back closes an idle sheet", async () => {
    installFakeApi({ ...me, "GET /messes/m1/billing/payments/today": todayPay, [`GET ${ACC}`]: acct });
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Record payment"));
    await screen.findByLabelText("Amount (₹)");
    await requestClose();
    await waitFor(() => expect(screen.queryByLabelText("Amount (₹)")).toBeNull());
  });
});
