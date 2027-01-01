import type { WhatsAppChatSummary } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn, S1 } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const CHATS = `/messes/${MESS_A}/whatsapp/chats`;
const incoming = (id: string, body: string) => ({ id, type: "text", body, direction: "IN" as const, status: null, errorCode: null, receivedAt: "2026-12-30T06:45:00.000Z" });
const OPEN = { blocked: null, until: "2026-12-31T06:45:00.000Z" };
const chat = (o: Partial<WhatsAppChatSummary> = {}): WhatsAppChatSummary => ({ id: "c1", phone: "+919876500001", studentId: S1, name: "Ravi Kumar", lastType: "text", lastBody: "is lunch ready?", lastDirection: "IN", lastAt: "2026-12-30T06:45:00.000Z", ...o });

describe("the messages inbox", () => {
  it("lists each person, and opens their conversation", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [chat(), chat({ id: "c2", phone: "+919876500099", studentId: null, name: null, lastType: "image", lastBody: "" })] }));
    api.on("GET", `${CHATS}/c1`, ok({ chat: chat(), messages: [incoming("c0", "hello"), incoming("c1", "is lunch ready?")], reply: OPEN }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    const list = await screen.findByRole("list", { name: "Chats" });
    expect(within(list).getByText("+91 98765 00099")).toBeTruthy();
    expect(within(list).getByText("Photo")).toBeTruthy();
    await user.click(within(list).getByRole("button", { name: /Ravi Kumar/ }));
    const conversation = await screen.findByRole("list", { name: "Conversation" });
    expect(within(conversation).getByText("hello")).toBeTruthy();
    expect(within(conversation).getByText("is lunch ready?")).toBeTruthy();
  });

  it("sends a typed reply, and keeps the words if it was refused", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [chat()] }));
    api.on("GET", `${CHATS}/c1`, ok({ chat: chat(), messages: [incoming("c1", "is lunch ready?")], reply: OPEN }));
    api.on("POST", `${CHATS}/c1/replies`, ok({ ...incoming("r1", "yes"), direction: "OUT", status: "FAILED", errorCode: "INVALID_RECIPIENT" }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    await user.click(within(await screen.findByRole("list", { name: "Chats" })).getByRole("button", { name: /Ravi Kumar/ }));
    const box = await screen.findByRole("textbox", { name: "Reply" });
    await user.type(box, "yes{Enter}");
    await waitFor(() => expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect((box as HTMLTextAreaElement).value).toBe("yes");
    api.on("POST", `${CHATS}/c1/replies`, ok({ ...incoming("r2", "yes"), direction: "OUT", status: "SENT" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));
  });

  it("has no reply box after 24 hours", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [chat()] }));
    api.on("GET", `${CHATS}/c1`, ok({ chat: chat(), messages: [incoming("c1", "is lunch ready?")], reply: { blocked: "WINDOW_CLOSED", until: null } }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    await user.click(within(await screen.findByRole("list", { name: "Chats" })).getByRole("button", { name: /Ravi Kumar/ }));
    expect(await screen.findByText(/within 24 hours/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  });

  it("says when nothing has arrived", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [] }));
    renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    expect(await screen.findByText("No messages yet")).toBeTruthy();
  });
});
