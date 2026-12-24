import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { currentUrl, renderApp } from "../../test/render";
import { detail, fail, listOf, MESS_A, ok, signedIn, S1, S2 } from "../../test/fake-api";

const LIST = `/messes/${MESS_A}/students`;
const ONE = `${LIST}/${S1}`;
const PATH = `/m/${MESS_A}/students/${S1}`;

function setup(student = detail()) {
  const api = signedIn();
  api.on("GET", LIST, ok(listOf([])));
  api.on("GET", ONE, ok(student));
  return api;
}
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);

describe("student details", () => {
  it("shows the record, WhatsApp state and the history, oldest first", async () => {
    setup(
      detail({
        history: [
          { action: "enrolled", at: "2026-12-01T05:00:00Z", by: "Asha" },
          { action: "deactivated", at: "2026-12-02T05:00:00Z", by: "Asha" },
          { action: "reactivated", at: "2026-12-03T05:00:00Z", by: null },
        ],
      }),
    );
    renderApp(PATH);
    expect(await screen.findByRole("heading", { name: "Ravi Kumar" })).toBeTruthy();
    expect(screen.getByText("+91 98765 00001")).toBeTruthy();
    const steps = within(screen.getByRole("list", { name: "" })).getAllByRole("listitem");
    expect(steps.map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^Enrolled.*by Asha/),
      expect.stringMatching(/^Deactivated.*by Asha/),
      expect.stringMatching(/^Reactivated/),
    ]);
    expect(steps[2]?.textContent).not.toContain(" by ");
    expect(screen.getByRole("link", { name: "Back to All students" }).getAttribute("href")).toBe(`/m/${MESS_A}/students`);
    expect(screen.getByRole("link", { name: "View Billing" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts/${S1}`);
    expect(screen.queryByText(/Billing: account/)).toBeNull();
  });

  it("says when a student has confirmed WhatsApp", async () => {
    setup(detail({ whatsappConfirmed: true, whatsappConfirmedAt: "2026-12-02T05:00:00Z" }));
    renderApp(PATH);
    await screen.findByRole("heading", { name: "Ravi Kumar" });
    expect(screen.getByText("WhatsApp confirmed")).toBeTruthy();
  });

  it("shows a loading state first", async () => {
    const api = signedIn();
    let release: (() => void) | undefined;
    api.on("GET", ONE, () => new Promise((resolve) => (release = () => resolve(ok(detail())))));
    renderApp(PATH);
    expect(await screen.findByText("Loading student…")).toBeTruthy();
    await waitFor(() => expect(release).toBeDefined()); // the loading text can show before the request starts
    release?.();
    expect(await screen.findByRole("heading", { name: "Ravi Kumar" })).toBeTruthy();
  });

  it("shows only Not found for a student that is not in this mess, revealing nothing", async () => {
    const api = signedIn();
    api.on("GET", ONE, fail(404, "NOT_FOUND"));
    renderApp(PATH);
    expect(await screen.findByText("Not found")).toBeTruthy();
    expect(screen.getByText("This student does not exist in this mess.")).toBeTruthy();
    expect(screen.queryByText("Ravi Kumar")).toBeNull();
  });

  it("offers a retry when loading fails", async () => {
    const api = signedIn();
    api.on("GET", ONE, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(PATH);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this student");
    api.on("GET", ONE, ok(detail()));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Ravi Kumar" })).toBeTruthy();
  });
});

describe("deactivating and reactivating", () => {
  it("asks first, explains, and only then deactivates", async () => {
    const api = setup();
    api.on("POST", `${ONE}/deactivate`, ok(detail({ status: "INACTIVE", deactivatedAt: "2026-12-05T05:00:00Z", history: [] })));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Deactivate" }));
    const dialog = await screen.findByRole("dialog", { name: "Deactivate Ravi Kumar?" });
    expect(dialog.textContent).toMatch(/lose access straight away/);

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", `${ONE}/deactivate`)).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.callsTo("POST", `${ONE}/deactivate`)[0]?.body).toEqual({});
    expect(screen.getByText("Ravi Kumar was deactivated.")).toBeTruthy();
    expect(screen.getByText("Deactivated", { selector: "span" })).toBeTruthy();
    expect(buttons()).toContain("Reactivate");
    expect(buttons()).not.toContain("Deactivate");
  });

  it("sends the deactivation once even if the button is clicked repeatedly", async () => {
    const api = setup();
    let release: (() => void) | undefined;
    api.on("POST", `${ONE}/deactivate`, () => new Promise((resolve) => (release = () => resolve(ok(detail({ status: "INACTIVE" }))))));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Deactivate" }));
    const confirm = within(await screen.findByRole("dialog")).getByRole("button", { name: "Deactivate" });
    await user.click(confirm);
    await user.click(confirm);
    expect(api.callsTo("POST", `${ONE}/deactivate`)).toHaveLength(1);
    release?.();
  });

  it("reactivates the same record, and warns that WhatsApp must be confirmed again", async () => {
    const api = setup(detail({ status: "INACTIVE", deactivatedAt: "2026-12-02T05:00:00Z" }));
    api.on("POST", `${ONE}/reactivate`, ok(detail({ status: "ACTIVE" })));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Reactivate" }));
    const dialog = await screen.findByRole("dialog", { name: "Reactivate Ravi Kumar?" });
    expect(dialog.textContent).toMatch(/same record, with the same history/);
    expect(dialog.textContent).toMatch(/confirm their number over WhatsApp again/);
    await user.click(within(dialog).getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.callsTo("POST", `${ONE}/reactivate`)).toHaveLength(1);
    expect(screen.getByText("Ravi Kumar was reactivated.")).toBeTruthy();
    expect(buttons()).toContain("Deactivate");
  });

  it("shows why it failed and does not carry the error into the next attempt", async () => {
    const api = setup();
    api.on("POST", `${ONE}/deactivate`, fail(409, "MEMBER_ALREADY_INACTIVE"));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Deactivate" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Deactivate" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already deactivated");
    expect(screen.getByRole("dialog")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("reporting a wrong number and enrolling the right one", () => {
  it("explains what it does, then moves straight on to the correct number", async () => {
    const api = setup();
    api.on("POST", `${ONE}/wrong-number`, ok(detail({ status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z", deactivatedAt: "2026-12-05T05:00:00Z" })));
    api.on("POST", LIST, ok(detail({ id: S2, name: "Ravi Kumar", phone: "+919876500002", replacesStudentId: S1 }), 201));
    api.on("GET", `${LIST}/${S2}`, ok(detail({ id: S2, name: "Ravi Kumar", phone: "+919876500002", replacesStudentId: S1 })));
    const { user } = renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Report wrong number" }));
    const warning = await screen.findByRole("dialog", { name: "Report a wrong number?" });
    for (const text of [/Access stops immediately/, /never be reactivated/, /Nothing is copied across/, /cannot be undone/, /\+91 98765 00001/]) {
      expect(warning.textContent).toMatch(text);
    }
    await user.click(within(warning).getByRole("button", { name: "Report wrong number" }));

    const form = await screen.findByRole("dialog", { name: "Enroll the correct number" });
    expect(api.callsTo("POST", `${ONE}/wrong-number`)).toHaveLength(1);
    expect(form.textContent).toMatch(/replaces the wrong number for Ravi Kumar/);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ravi Kumar");
    expect((screen.getByLabelText("Mobile number") as HTMLInputElement).value).toBe("");

    await user.type(screen.getByLabelText("Mobile number"), "98765 00002");
    await user.click(within(form).getByRole("button", { name: "Enroll correct number" }));

    expect(await screen.findByText("Replaces:")).toBeTruthy();
    expect(api.callsTo("POST", LIST)[0]?.body).toEqual({ name: "Ravi Kumar", phone: "+919876500002", replacesStudentId: S1 });
    expect(currentUrl()).toBe(`/m/${MESS_A}/students/${S2}`);
    expect(screen.getByRole("link", { name: "The record with the wrong number" }).getAttribute("href")).toBe(`/m/${MESS_A}/students/${S1}`);
  });

  it("lets the messwala skip the replacement for now, and come back to it", async () => {
    const api = setup();
    api.on("POST", `${ONE}/wrong-number`, ok(detail({ status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z" })));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Report wrong number" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Report wrong number" }));
    await screen.findByRole("dialog", { name: "Enroll the correct number" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("This number was reported as wrong")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Enroll the correct number" }));
    expect(await screen.findByRole("dialog", { name: "Enroll the correct number" })).toBeTruthy();
  });

  it("offers no way to bring a wrong-number record back", async () => {
    setup(detail({ status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z", deactivatedAt: "2026-12-05T05:00:00Z", replacedByStudentId: S2 }));
    renderApp(PATH);
    await screen.findByText("This number was reported as wrong");
    for (const label of ["Reactivate", "Deactivate", "Report wrong number", "Enroll the correct number"]) {
      expect(buttons()).not.toContain(label);
    }
    expect(screen.getByRole("link", { name: "View the student with the correct number" }).getAttribute("href")).toBe(`/m/${MESS_A}/students/${S2}`);
    expect(screen.queryByRole("heading", { name: "Actions" })).toBeNull();
  });

  it("explains a refusal while reporting, and leaves the record as it was", async () => {
    const api = setup();
    api.on("POST", `${ONE}/wrong-number`, fail(403, "FORBIDDEN"));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Report wrong number" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Report wrong number" }));
    expect((await screen.findByRole("alert")).textContent).toContain("do not have permission");
    expect(screen.queryByRole("dialog", { name: "Enroll the correct number" })).toBeNull();
    expect(buttons()).toContain("Deactivate");
  });

  it("explains when the correct number was already enrolled for this student", async () => {
    const api = setup(detail({ status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z" }));
    api.on("POST", LIST, fail(409, "MEMBER_ALREADY_REPLACED"));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Enroll the correct number" }));
    await user.type(screen.getByLabelText("Mobile number"), "9876500002");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Enroll correct number" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already been enrolled");
  });

  it("never fails silently: a problem the form cannot place next to a field is still shown, and nothing is sent", async () => {
    const api = setup(detail({ id: "not-a-valid-id", status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z" }));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Enroll the correct number" }));
    await user.type(screen.getByLabelText("Mobile number"), "9876500002");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Enroll correct number" }));
    expect((await screen.findByRole("alert")).textContent).toContain("check the details");
    expect(api.callsTo("POST", LIST)).toHaveLength(0);
  });

  it("does not let a number that was reported wrong be used as the replacement", async () => {
    const api = setup(detail({ status: "WRONG_NUMBER", wrongNumberAt: "2026-12-05T05:00:00Z" }));
    api.on("POST", LIST, fail(409, "PHONE_PREVIOUSLY_WRONG"));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("button", { name: "Enroll the correct number" }));
    await user.type(screen.getByLabelText("Mobile number"), "9876500001");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Enroll correct number" }));
    expect(await screen.findByText("Use the student's correct number instead.")).toBeTruthy();
    expect(screen.queryByLabelText("This is a different person who owns this number")).toBeNull(); // no way round it
  });
});
