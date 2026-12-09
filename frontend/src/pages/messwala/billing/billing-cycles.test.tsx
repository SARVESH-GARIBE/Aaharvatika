import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, ok } from "../../../test/fake-api";
import { B, billingApi, closePreview, cycle, cycleList, DEC, JAN, page, RAVI, reconciliation, summary, totals } from "../../../test/billing-fixtures";
import { renderApp } from "../../../test/render";

const fees = {
  month: "2027-01",
  policyId: "0190cccc-4444-7000-8000-000000000001",
  fees: [
    {
      subscriptionId: "0190cccc-5555-7000-8000-000000000001",
      memberId: RAVI,
      studentName: "Ravi Kumar",
      planName: "Full tiffin",
      planVersion: 1,
      coverageFrom: "2027-01-01",
      coverageTo: "2027-01-31",
      scheduledMeals: 62,
      coveredMeals: 62,
      mealPartPaise: 296_050,
      fixedPartPaise: 3_950,
      feePaise: 300_000,
    },
  ],
  totalFeesPaise: 300_000,
  previewHash: "a".repeat(64),
};

describe("opening a billing month", () => {
  it("previews every fee from the server, then opens exactly that preview (its hash)", async () => {
    const api = billingApi();
    api.on("POST", `${B}/cycles/preview-open`, ok(fees));
    api.on("POST", `${B}/cycles/open`, ok({ cycle: cycle({ id: JAN, month: "2027-01" }), fees: fees.fees, totalFeesPaise: 300_000 }, 201));
    const { user } = renderApp(page("/cycles"));
    expect((await screen.findByRole("list", { name: "Billing cycles" })).textContent).toMatch(/December 2026.*Open.*Opened by Asha/);
    await user.click(screen.getByRole("button", { name: "Open January 2027…" }));
    const dialog = await screen.findByRole("dialog", { name: "Open January 2027?" });
    const table = await within(dialog).findByRole("table", { name: "Fees to post" });
    expect(table.textContent).toMatch(/Ravi Kumar.*Full tiffin v1.*62\/62.*₹3,000\.00/);
    expect(dialog.textContent).toContain("Total to post: ₹3,000.00");
    expect(api.callsTo("POST", `${B}/cycles/open`)).toHaveLength(0); // nothing posted by previewing
    await user.click(within(dialog).getByRole("button", { name: "Open January 2027" }));
    expect(await screen.findByText("January 2027 opened: 1 plan fee posted (₹3,000.00).")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/cycles/open`)[0]?.body).toEqual({ month: "2027-01", previewHash: "a".repeat(64) });
  });

  it("a stale preview is refused by the server; the messwala previews again before opening", async () => {
    const api = billingApi();
    api.on("POST", `${B}/cycles/preview-open`, ok(fees));
    api.on("POST", `${B}/cycles/open`, fail(409, "PREVIEW_STALE"));
    const { user } = renderApp(page("/cycles"));
    await user.click(await screen.findByRole("button", { name: "Open January 2027…" }));
    const dialog = await screen.findByRole("dialog", { name: "Open January 2027?" });
    await within(dialog).findByRole("table", { name: "Fees to post" });
    await user.click(within(dialog).getByRole("button", { name: "Open January 2027" }));
    expect(await within(dialog).findByText(/Something changed since the preview/)).toBeTruthy();
    api.on("POST", `${B}/cycles/preview-open`, ok({ ...fees, previewHash: "b".repeat(64) }));
    await user.click(within(dialog).getByRole("button", { name: "Preview again" }));
    await waitFor(() => expect(api.callsTo("POST", `${B}/cycles/preview-open`)).toHaveLength(2));
    api.on("POST", `${B}/cycles/open`, ok({ cycle: cycle({ id: JAN, month: "2027-01" }), fees: fees.fees, totalFeesPaise: 300_000 }, 201));
    await user.click(await within(dialog).findByRole("button", { name: "Open January 2027" }));
    await screen.findByText(/January 2027 opened/);
    expect(api.callsTo("POST", `${B}/cycles/open`).at(-1)?.body).toEqual({ month: "2027-01", previewHash: "b".repeat(64) });
  });

  it("without a policy there is nothing to open, and the screen says why", async () => {
    const api = billingApi();
    api.on("GET", `${B}/cycles`, ok(cycleList([], null)));
    renderApp(page("/cycles"));
    expect(await screen.findByText("No billing month opened yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set the billing policy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Open .*…$/ })).toBeNull();
  });
});

describe("closing a billing month", () => {
  it("shows pending settlement (not yet posted) and the blockers; close is disabled until they clear", async () => {
    billingApi();
    renderApp(page(`/cycles/${DEC}`));
    const close = await screen.findByRole("region", { name: "Close this month" });
    await waitFor(() => expect(close.textContent).toContain("This month cannot close yet"));
    expect(close.textContent).toMatch(/Pending settlement — charges₹86\.00Not yet posted/);
    expect(close.textContent).toContain("The month is not over yet.");
    expect(close.textContent).toContain("Open the next month first");
    expect((within(close).getByRole("button", { name: "Close December 2026…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("region", { name: "Cycle totals" }).textContent).toContain("Balance so far (posted)₹500.00");
  });

  it("closes after an explicit confirmation; a failed late event stops it and says where to look", async () => {
    const api = billingApi();
    api.on("POST", `${B}/cycles/${DEC}/preview-close`, ok(closePreview({ blockers: [], pendingEvents: 1 })));
    api.on("POST", `${B}/cycles/${DEC}/close`, fail(409, "BILLING_EVENTS_FAILED", { eventKeys: ["void:x"] }));
    const { user } = renderApp(page(`/cycles/${DEC}`));
    const close = await screen.findByRole("region", { name: "Close this month" });
    await waitFor(() => expect(close.textContent).toContain("Late meal events are waiting"));
    await user.click(within(close).getByRole("button", { name: "Close December 2026…" }));
    const dialog = await screen.findByRole("dialog", { name: "Close December 2026?" });
    expect(dialog.textContent).toContain("The month can never be changed again");
    await user.click(within(dialog).getByRole("button", { name: "Close month" }));
    expect(await within(dialog).findByText(/A late meal event could not be settled, so the month was not closed/)).toBeTruthy();

    api.on("POST", `${B}/cycles/${DEC}/close`, ok({ cycle: cycle({ state: "CLOSED" }), posted: 7, reversed: 0, lateEventsProcessed: 1, statements: 2 }));
    await user.click(within(dialog).getByRole("button", { name: "Close month" }));
    expect(await screen.findByText("December 2026 closed: 7 entries posted, 2 statements frozen.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/cycles/${DEC}/close`)).toHaveLength(2);
  });

  it("a closed month shows frozen statements, linked to each student's statement", async () => {
    const api = billingApi();
    const STATEMENT = "0190cccc-7777-7000-8000-000000000001";
    api.on("GET", `${B}/summary`, ok(summary({ cycle: cycle({ state: "CLOSED", closedByName: "Asha" }), basis: "FROZEN", accounts: [{ memberId: RAVI, studentName: "Ravi Kumar", statementId: STATEMENT, ...totals() }] })));
    api.on("GET", `${B}/statements/${STATEMENT}`, ok({ id: STATEMENT, cycleId: DEC, month: "2026-12", memberId: RAVI, studentName: "Ravi Kumar", createdAt: "2027-01-02T00:00:00.000Z", ...totals(), lines: [] }));
    const { user } = renderApp(page(`/cycles/${DEC}`));
    expect(await screen.findByRole("heading", { name: "Statements (frozen)" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Close this month" })).toBeNull();
    expect(api.callsTo("POST", `${B}/cycles/${DEC}/preview-close`)).toHaveLength(0);
    await user.click(screen.getByRole("link", { name: "Ravi Kumar" }));
    expect(await screen.findByRole("heading", { name: "Ravi Kumar", level: 1 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Statement totals" }).textContent).toContain("Closing balance₹500.00");
  });
});

describe("reconciliation", () => {
  const uncovered = { collectionId: "0190c011-0000-7000-8000-000000000009", memberId: RAVI, studentName: "Ravi Kumar", date: "2026-12-10", mealTypeId: "m", mealName: "Lunch", collectedAt: "2026-12-10T07:00:00.000Z", dismissal: null };

  it("lists uncovered collections; dismissing needs a reason and never touches the ledger", async () => {
    const api = billingApi();
    api.on("GET", `${B}/cycles/${DEC}/reconciliation`, ok(reconciliation({ uncoveredCollections: [uncovered], openUncoveredCount: 1 })));
    api.on("POST", /\/uncovered-collections\/.*\/dismiss$/, ok({ id: "d1", collectionId: uncovered.collectionId, cycleId: DEC, reason: "Paid at the counter", dismissedByName: "Asha", dismissedAt: "2027-01-02T00:00:00.000Z" }, 201));
    const { user } = renderApp(page(`/cycles/${DEC}`));
    const list = await screen.findByRole("list", { name: "Uncovered collections" });
    expect(list.textContent).toMatch(/Ravi Kumar.*Lunch.*To review/);
    expect(screen.getByText(/· 1 to review of 1/)).toBeTruthy();
    await user.click(within(list).getByRole("button", { name: "Dismiss…" }));
    const dialog = await screen.findByRole("dialog", { name: "Dismiss this uncovered collection?" });
    await user.click(within(dialog).getByRole("button", { name: "Dismiss — no charge" }));
    expect(api.calls.filter((c) => c.path.endsWith("/dismiss"))).toHaveLength(0);
    await user.type(within(dialog).getByLabelText("Reason (required)"), "Paid at the counter");
    await user.click(within(dialog).getByRole("button", { name: "Dismiss — no charge" }));
    await screen.findByText("Collection dismissed: no charge.");
    const call = api.calls.find((c) => c.path.endsWith("/dismiss"));
    expect(call?.path).toBe(`${B}/cycles/${DEC}/uncovered-collections/${uncovered.collectionId}/dismiss`);
    expect(call?.body).toEqual({ reason: "Paid at the counter" });
    expect(api.calls.some((c) => c.method === "POST" && /accounts|ledger/.test(c.path))).toBe(false);
  });

  it("shows dismissed ones with their reason, and retries failed late events", async () => {
    const api = billingApi();
    api.on(
      "GET",
      `${B}/cycles/${DEC}/reconciliation`,
      ok(
        reconciliation({
          uncoveredCollections: [{ ...uncovered, dismissal: { id: "d1", collectionId: uncovered.collectionId, cycleId: DEC, reason: "Paid at the counter", dismissedByName: "Asha", dismissedAt: "2027-01-02T00:00:00.000Z" } }],
          pendingEvents: [
            { id: "o1", eventKey: "void:x", memberId: RAVI, studentName: "Ravi Kumar", serviceDate: "2026-11-30", mealTypeId: "m", sourceMonth: "2026-11", status: "FAILED", attempts: 5, lastErrorCode: "SETTLEMENT_MISMATCH", nextAttemptAt: null, processedAt: null, processedCycleId: null, createdAt: "2026-12-02T00:00:00.000Z" },
          ],
        }),
      ),
    );
    api.on("POST", `${B}/outbox/retry`, ok({ reset: 1, processed: 1, failed: 0, skipped: 0 }));
    const { user } = renderApp(page(`/cycles/${DEC}`));
    const list = await screen.findByRole("list", { name: "Uncovered collections" });
    expect(list.textContent).toMatch(/Dismissed.*Paid at the counter — Asha/);
    expect(within(list).queryByRole("button", { name: "Dismiss…" })).toBeNull();
    expect(screen.getByRole("list", { name: "Pending events" }).textContent).toMatch(/Ravi Kumar.*Failed.*5 attempt\(s\) · SETTLEMENT_MISMATCH/);
    await user.click(screen.getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("Retried 1 event(s): 1 settled, 0 failed.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/outbox/retry`)).toHaveLength(1);
  });
});
