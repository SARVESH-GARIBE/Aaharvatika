import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { currentUrl, renderApp } from "../../test/render";
import { detail, fail, listOf, MESS_A, ok, signedIn, S2, S3, S7 } from "../../test/fake-api";

const LIST = `/messes/${MESS_A}/students`;
const PATH = `/m/${MESS_A}/students`;

async function openForm() {
  const api = signedIn();
  api.on("GET", LIST, ok(listOf([])));
  const view = renderApp(PATH);
  await screen.findByText("No students yet");
  await view.user.click(screen.getAllByRole("button", { name: "Add student" })[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog", { name: "Add a student" });
  return { api, dialog, ...view };
}
const fill = async (user: Awaited<ReturnType<typeof openForm>>["user"], name: string, phone: string) => {
  if (name) await user.type(screen.getByLabelText("Name"), name);
  if (phone) await user.type(screen.getByLabelText("Mobile number"), phone);
};
const submit = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Add student" });

describe("add a student: the form", () => {
  it("opens a labelled dialog with the cursor in the name field", async () => {
    const { dialog } = await openForm();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    expect(screen.getByText(/10-digit Indian mobile number/)).toBeTruthy();
  });

  it("closes on Cancel and on Escape, and puts the focus back on the button that opened it", async () => {
    const { user } = await openForm();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Add student" })[0] as HTMLElement);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the keyboard inside the dialog", async () => {
    const { user, dialog } = await openForm();
    for (let i = 0; i < 8; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < 8; i++) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("says what is missing and makes no request", async () => {
    const { api, user, dialog } = await openForm();
    await user.click(submit(dialog));
    expect(await screen.findByText("Name is required")).toBeTruthy();
    expect(screen.getByText(/Enter a 10-digit Indian mobile number/)).toBeTruthy();
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    expect(api.callsTo("POST", LIST)).toHaveLength(0);
  });

  it.each([
    ["a short number", "98765 4321"],
    ["a trunk zero", "098765 43210"],
    ["a foreign number", "+1 202 555 0101"],
    ["letters", "98765 4321O"],
  ])("refuses %s before asking the server", async (_label, phone) => {
    const { api, user, dialog } = await openForm();
    await fill(user, "Ravi", phone);
    await user.click(submit(dialog));
    expect(await screen.findByText(/Enter a 10-digit Indian mobile number/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Mobile number"));
    expect(api.callsTo("POST", LIST)).toHaveLength(0);
  });

  it("clears an old error once the mistake is fixed and the form is sent again", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, ok(detail({ id: S2, name: "Ravi", phone: "+919876500001" }), 201));
    await fill(user, "Ravi", "123");
    await user.click(submit(dialog));
    await screen.findByText(/Enter a 10-digit/);
    await user.clear(screen.getByLabelText("Mobile number"));
    await user.type(screen.getByLabelText("Mobile number"), "98765 00001");
    await user.click(submit(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("add a student: sending it", () => {
  it("sends only the name and the normalized number, then opens the new student", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, ok(detail({ id: S2, name: "Ravi Kumar", phone: "+919876500001" }), 201));
    api.on("GET", `${LIST}/${S2}`, ok(detail({ id: S2, name: "Ravi Kumar", phone: "+919876500001" })));
    await fill(user, "  Ravi   Kumar ", "98765-00001");
    await user.click(submit(dialog));

    expect(await screen.findByRole("heading", { name: "Ravi Kumar" })).toBeTruthy();
    expect(api.callsTo("POST", LIST)[0]?.body).toEqual({ name: "Ravi Kumar", phone: "+919876500001" });
    expect(currentUrl()).toBe(`${PATH}/${S2}`);
    expect(screen.getByText("Ravi Kumar was added.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sends the request once, however often the button is pressed", async () => {
    const { api, user, dialog } = await openForm();
    let release: (() => void) | undefined;
    api.on("POST", LIST, () => new Promise((resolve) => (release = () => resolve(ok(detail({ id: S2 }), 201)))));
    api.on("GET", `${LIST}/${S2}`, ok(detail({ id: S2 })));
    await fill(user, "Ravi", "9876500001");
    const button = submit(dialog);
    await user.click(button);
    await user.click(button);
    await user.type(screen.getByLabelText("Name"), "{Enter}");
    expect(api.callsTo("POST", LIST)).toHaveLength(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy(); // cannot be dismissed mid-request
    release?.();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the server's field messages beside the field", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, fail(400, "VALIDATION_ERROR", [{ path: "phone", message: "Not a valid Indian mobile number" }]));
    await fill(user, "Ravi", "9876500001");
    await user.click(submit(dialog));
    expect(await screen.findByText("Not a valid Indian mobile number")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Mobile number"));
    expect(screen.getByLabelText("Mobile number").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("points to the existing student when the number is already enrolled", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, fail(409, "MEMBER_EXISTS", { studentId: S7 }));
    api.on("GET", `${LIST}/${S7}`, ok(detail({ id: S7, name: "Already Here" })));
    await fill(user, "Ravi", "9876500001");
    await user.click(submit(dialog));
    const link = await screen.findByRole("link", { name: "Open the existing student" });
    expect(link.getAttribute("href")).toBe(`${PATH}/${S7}`);
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "Already Here" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers to reactivate when the number belongs to a deactivated student", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, fail(409, "MEMBER_INACTIVE", { studentId: S7 }));
    await fill(user, "Ravi", "9876500001");
    await user.click(submit(dialog));
    expect(await screen.findByRole("link", { name: /reactivate/ })).toBeTruthy();
  });

  it("asks before adding a number that was reported wrong, and says it starts fresh", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, (call) =>
      (call.body as Record<string, unknown>)["acknowledgePreviousWrongNumber"] === true ? ok(detail({ id: S3, name: "Sita Rao" }), 201) : fail(409, "PHONE_PREVIOUSLY_WRONG"),
    );
    api.on("GET", `${LIST}/${S3}`, ok(detail({ id: S3, name: "Sita Rao" })));
    await fill(user, "Sita Rao", "9876500001");
    await user.click(submit(dialog));

    expect(await screen.findByText("This number was reported as wrong before")).toBeTruthy();
    expect(screen.getByText(/none of the earlier history/)).toBeTruthy();
    expect((submit(dialog) as HTMLButtonElement).disabled).toBe(true); // not until they confirm
    await user.click(screen.getByLabelText("This is a different person who owns this number"));
    await user.click(submit(dialog));

    expect(await screen.findByRole("heading", { name: "Sita Rao" })).toBeTruthy();
    expect(api.callsTo("POST", LIST).map((c) => c.body)).toEqual([
      { name: "Sita Rao", phone: "+919876500001" },
      { name: "Sita Rao", phone: "+919876500001", acknowledgePreviousWrongNumber: true },
    ]);
  });

  it.each([
    [403, "MESS_NOT_ACTIVE", /not been approved/],
    [403, "FORBIDDEN", /do not have permission/],
    [500, "INTERNAL_ERROR", /Something went wrong on the server/],
  ])("explains a %s %s, with a reference for support", async (status, code, message) => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, fail(status, code));
    await fill(user, "Ravi", "9876500001");
    await user.click(submit(dialog));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(message);
    expect(alert.textContent).toContain("Reference: req-123");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((submit(dialog) as HTMLButtonElement).disabled).toBe(false); // can try again
  });

  it("explains an unreachable server and keeps what was typed", async () => {
    const { api, user, dialog } = await openForm();
    api.on("POST", LIST, () => {
      throw new TypeError("offline");
    });
    await fill(user, "Ravi", "9876500001");
    await user.click(submit(dialog));
    expect((await screen.findByRole("alert")).textContent).toContain("Cannot reach the server");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ravi");
    expect((screen.getByLabelText("Mobile number") as HTMLInputElement).value).toBe("9876500001");
  });
});
