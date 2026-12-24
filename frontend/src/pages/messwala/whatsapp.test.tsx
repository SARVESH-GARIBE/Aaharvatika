import type { StudentWhatsAppResponse, WhatsAppMessageView, WhatsAppMessagesResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { detail, listOf, MESS_A, ok, signedIn, S1 } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const LIST = `/messes/${MESS_A}/students`;
const WA = `${LIST}/${S1}/whatsapp`;

const status = (o: Partial<StudentWhatsAppResponse> = {}): StudentWhatsAppResponse => ({
  state: "NOT_INVITED",
  confirmedAt: null,
  optedOutAt: null,
  invite: null,
  consents: [],
  messages: [],
  deliveryEnabled: false,
  ...o,
});

const message = (o: Partial<WhatsAppMessageView> = {}): WhatsAppMessageView => ({
  id: "m1",
  memberId: S1,
  studentName: "Ravi Kumar",
  kind: "MEAL_PASS",
  status: "SENT",
  date: "2026-12-10",
  mealName: "Lunch",
  detail: null,
  attempts: 1,
  lastError: null,
  createdAt: "2026-12-10T06:45:00.000Z",
  sentAt: "2026-12-10T06:45:02.000Z",
  deliveredAt: null,
  readAt: null,
  failedAt: null,
  cancelledAt: null,
  ...o,
});

function setup(wa: StudentWhatsAppResponse) {
  const api = signedIn();
  api.on("GET", LIST, ok(listOf([])));
  api.on("GET", `${LIST}/${S1}`, ok(detail()));
  api.on("GET", WA, ok(wa));
  return api;
}

describe("a student's WhatsApp", () => {
  it("creates a one-time opt-in code to hand over in person, and says when WhatsApp is not connected", async () => {
    const api = setup(status());
    api.on("POST", `${WA}/invite`, ok({ code: "ABCD-EFGH", expiresAt: "2026-12-12T06:00:00.000Z", instruction: "JOIN ABCD-EFGH" }, 201));
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: /WhatsApp/ });
    expect(await within(panel).findByText("Not set up")).toBeTruthy();
    expect(panel.textContent).toContain("WhatsApp is not connected yet: messages are queued.");
    api.on("GET", WA, ok(status({ state: "INVITED", invite: { createdAt: "2026-12-10T06:00:00.000Z", expiresAt: "2026-12-12T06:00:00.000Z" } })));
    await user.click(within(panel).getByRole("button", { name: "Create opt-in code" }));
    expect((await within(panel).findByLabelText("Opt-in code")).textContent).toBe("ABCD-EFGH");
    expect(panel.textContent).toContain("Give this code to Ravi Kumar in person. It is shown only once.");
    expect(panel.textContent).toContain("“JOIN ABCD-EFGH”");
    expect(api.callsTo("POST", `${WA}/invite`)).toHaveLength(1);
  });

  it("records an opt-out only after confirmation, and shows consent history and delivery states truthfully", async () => {
    const api = setup(
      status({
        state: "CONFIRMED",
        confirmedAt: "2026-12-09T05:00:00.000Z",
        deliveryEnabled: true,
        consents: [{ kind: "OPT_IN", source: "STUDENT_WHATSAPP", at: "2026-12-09T05:00:00.000Z", recordedByName: null }],
        messages: [
          message(),
          message({ id: "m2", status: "FAILED", lastError: "INVALID_RECIPIENT", failedAt: "2026-12-10T06:46:00.000Z", sentAt: null }),
          message({ id: "m3", status: "CANCELLED", detail: "ALREADY_COLLECTED", cancelledAt: "2026-12-10T06:47:00.000Z", sentAt: null }),
          message({ id: "m4", kind: "PASS_UNAVAILABLE", date: null, mealName: null, status: "DELIVERED", detail: "NO_MEAL_OPEN", deliveredAt: "2026-12-10T06:48:00.000Z" }),
        ],
      }),
    );
    api.on("POST", `${WA}/opt-out`, ok(status({ state: "OPTED_OUT" })));
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: /WhatsApp/ });
    expect(await within(panel).findByText("Opted in")).toBeTruthy();
    expect(within(panel).getByRole("list", { name: "WhatsApp consent history" }).textContent).toContain("Opted in by the student on WhatsApp");
    const rows = within(within(panel).getByRole("list", { name: "WhatsApp messages" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toContain("Meal pass · Lunch");
    expect(rows[0]).toContain("Sent (not yet confirmed delivered)");
    expect(rows[1]).toContain("Failed: this number cannot receive WhatsApp messages.");
    expect(rows[2]).toContain("Not sent: the meal was already collected.");
    expect(rows[3]).toContain("Delivered");
    expect(rows[3]).toContain("Reason: no meal was open for collection.");
    expect(panel.textContent).not.toContain("not connected");

    await user.click(within(panel).getByRole("button", { name: "Record opt-out" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Meals and the meal plan are not affected.");
    expect(api.callsTo("POST", `${WA}/opt-out`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Record opt-out" }));
    await waitFor(() => expect(api.callsTo("POST", `${WA}/opt-out`).map((c) => c.body)).toEqual([{ confirm: true }]));
  });

  it("offers no WhatsApp actions to a deactivated student", async () => {
    setup(status({ state: "INACTIVE" }));
    renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: /WhatsApp/ });
    expect(await within(panel).findByText("Unavailable")).toBeTruthy();
    expect(within(panel).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("the WhatsApp delivery page", () => {
  const page = (o: Partial<WhatsAppMessagesResponse> = {}): WhatsAppMessagesResponse => ({
    deliveryEnabled: false,
    summary: { QUEUED: 2, SENDING: 0, SENT: 5, DELIVERED: 3, READ: 1, FAILED: 1, CANCELLED: 0 },
    messages: [message(), message({ id: "m2", studentName: "Priya Sharma", status: "FAILED", lastError: "PROVIDER_UNAVAILABLE", attempts: 5 })],
    ...o,
  });

  it("summarizes the last 7 days, lists messages by student and filters problems", async () => {
    const api = signedIn();
    api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: false }));
    api.on("GET", `/messes/${MESS_A}/students`, (call) => ok({ ...listOf([]), total: call.query["whatsapp"] === "confirmed" ? 7 : 3 }));
    api.on("GET", `/messes/${MESS_A}/whatsapp/messages`, (call) => ok(call.query["status"] === "problems" ? page({ messages: [page().messages[1]!] }) : page()));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    expect(await screen.findByRole("heading", { name: "WhatsApp", level: 1 })).toBeTruthy();
    expect(await screen.findByText("WhatsApp is not connected")).toBeTruthy();
    const tiles = screen.getByRole("group", { name: "Last 7 days" });
    expect(tiles.textContent).toMatch(/All messages12.*Delivered or read4.*Waiting to send2.*Failed or not sent1/);
    const summary = screen.getByLabelText("Messages by status, last 7 days");
    expect(summary.textContent).toMatch(/Read1.*Delivered3.*Sent, not yet confirmed5.*Waiting to send2.*Failed1/);
    const messages = () => screen.getByRole("region", { name: /^(Messages|Failed or not sent)$/ });
    const list = () => within(messages()).getAllByRole("listitem").map((li) => li.textContent);
    expect(list()).toHaveLength(2);
    expect(list()[1]).toContain("Priya Sharma");
    expect(list()[1]).toContain("Failed: WhatsApp could not be reached.");
    expect(document.body.textContent).not.toMatch(/\+91|98765/);
    expect((await screen.findByRole("region", { name: "Students on WhatsApp" })).textContent).toContain("7 of 10 active students get messages");
    expect((await screen.findByRole("region", { name: "Tell in person" })).textContent).toContain("Priya Sharma");

    await user.type(within(messages()).getByLabelText("Search student"), "ravi");
    expect(list()).toHaveLength(1);
    await user.clear(within(messages()).getByLabelText("Search student"));

    await user.click(screen.getByRole("button", { name: /^Failed or not sent/ }));
    await waitFor(() => expect(list()).toHaveLength(1));
    expect(screen.getByRole("region", { name: "Failed or not sent" })).toBeTruthy();
    expect(api.callsTo("GET", `/messes/${MESS_A}/whatsapp/messages`).at(-1)?.query).toEqual({ status: "problems" });
    // The navigation links here, under People.
    expect(screen.getByRole("link", { name: "WhatsApp" }).getAttribute("href")).toBe(`/m/${MESS_A}/whatsapp`);
  });
});
