import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { COMPANY } from "../../lib/company";
import { fail, mockApi } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

/** The public policy pages: open with no sign-in, name the company exactly, and promise nothing the product does not do. */
const signedOut = () => mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);

describe("the public policy pages", () => {
  it.each([
    ["/privacy", "Privacy Policy"],
    ["/terms", "Terms of Service"],
    ["/data-deletion", "Data deletion"],
  ])("%s opens without signing in, with the legal name, address and contact email", async (path, title) => {
    signedOut();
    renderApp(path);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(currentUrl()).toBe(path); // not sent to /login
    expect(screen.getAllByText(COMPANY.legalName).length).toBeGreaterThan(0);
    expect(COMPANY.legalName).toBe("BLUENEURON TECHNOLOGIES PRIVATE LIMITED"); // must equal the Certificate of Incorporation
    expect(screen.getAllByText(COMPANY.registeredAddress).length).toBeGreaterThan(0);
    const mails = screen.getAllByRole("link").filter((a) => a.getAttribute("href")?.startsWith("mailto:"));
    expect(mails.length).toBeGreaterThan(0);
    expect(mails.every((a) => a.getAttribute("href")!.includes(COMPANY.contactEmail))).toBe(true);
  });

  it("invents no telephone number, and leaves unconfirmed details as visible placeholders", async () => {
    signedOut();
    renderApp("/terms");
    await screen.findByRole("heading", { level: 1, name: "Terms of Service" });
    expect(document.querySelector("a[href^='tel:']")).toBeNull();
    expect(document.body.textContent).toMatch(/\[city whose courts have jurisdiction: to be confirmed by the company\]/);
    expect(document.body.textContent).toMatch(/\[limit of liability, if any: to be confirmed by the company\]/);
  });

  it("the deletion page says plainly that there is no delete button yet, and describes the WhatsApp disconnect that exists", async () => {
    signedOut();
    renderApp("/data-deletion");
    await screen.findByRole("heading", { level: 1, name: "Data deletion" });
    expect(document.body.textContent).toMatch(/not yet a delete button/i);
    expect(document.body.textContent).toMatch(/Disconnect/);
    expect(document.body.textContent).toMatch(/erases the access token/i);
    expect(document.body.textContent).toMatch(/STOP/);
  });

  it("the privacy policy covers each role's data, WhatsApp and Meta, retention and the rights contact", async () => {
    signedOut();
    renderApp("/privacy");
    await screen.findByRole("heading", { level: 1, name: "Privacy Policy" });
    const text = document.body.textContent ?? "";
    for (const part of [/kitchen staff/i, /delivery partner/i, /students/i, /Messwala/, /Embedded Signup/, /phone-number ID/, /encrypted/i, /Meta/, /one mess/i, /How long we keep it/, /Your choices and rights/]) expect(text).toMatch(part);
    expect(text).not.toMatch(/we (do not|never) (store|keep) (any )?(your )?(messages|data)/i);
  });

  it("the sign-in page links to all three, and each link works", async () => {
    signedOut();
    const { user } = renderApp("/login");
    await user.click(await screen.findByRole("link", { name: "Privacy Policy" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Privacy Policy" })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Terms of Service" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Terms of Service" })).toBeTruthy();
    await user.click(screen.getAllByRole("link", { name: "Data deletion" })[0]!);
    expect(await screen.findByRole("heading", { level: 1, name: "Data deletion" })).toBeTruthy();
    expect(currentUrl()).toBe("/data-deletion");
  });
});
