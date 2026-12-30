import type { WhatsAppChatSummary } from "@aaharvatika/shared";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn, S1 } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const CHATS = `/messes/${MESS_A}/whatsapp/chats`;
const chat = (o: Partial<WhatsAppChatSummary> = {}): WhatsAppChatSummary => ({ id: "c1", phone: "+919876500001", studentId: S1, name: "Ravi Kumar", lastType: "text", lastBody: "is lunch ready?", lastAt: "2026-12-30T06:45:00.000Z", ...o });

describe("the messages inbox", () => {
  it("lists each person, and opens their conversation", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [chat(), chat({ id: "c2", phone: "+919876500099", studentId: null, name: null, lastType: "image", lastBody: "" })] }));
    api.on("GET", `${CHATS}/c1`, ok({ chat: chat(), messages: [{ id: "c0", type: "text", body: "hello", receivedAt: "2026-12-30T06:40:00.000Z" }, { id: "c1", type: "text", body: "is lunch ready?", receivedAt: "2026-12-30T06:45:00.000Z" }] }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    const list = await screen.findByRole("list", { name: "Chats" });
    expect(within(list).getByText("+91 98765 00099")).toBeTruthy();
    expect(within(list).getByText("Photo")).toBeTruthy();
    await user.click(within(list).getByRole("button", { name: /Ravi Kumar/ }));
    const conversation = await screen.findByRole("list", { name: "Conversation" });
    expect(within(conversation).getByText("hello")).toBeTruthy();
    expect(within(conversation).getByText("is lunch ready?")).toBeTruthy();
  });

  it("says when nothing has arrived", async () => {
    const api = signedIn();
    api.on("GET", CHATS, ok({ items: [] }));
    renderApp(`/m/${MESS_A}/whatsapp/inbox`);
    expect(await screen.findByText("No messages yet")).toBeTruthy();
  });
});
