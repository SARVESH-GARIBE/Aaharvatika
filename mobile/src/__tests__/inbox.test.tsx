import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const chat = { id: "c1", phone: "+919876543210", studentId: "st1", name: "Ravi Kumar", lastType: "text", lastBody: "Is dinner on?", lastDirection: "IN", lastAt: "2026-12-25T06:00:00Z" };
const incoming = { id: "c1", type: "text", body: "Is dinner on?", direction: "IN", status: null, errorCode: null, receivedAt: "2026-12-25T06:00:00Z" };
const thread = (reply: Record<string, unknown> = { blocked: null, until: "2026-12-26T06:00:00Z" }) => ({ body: { chat, messages: [incoming], reply } });
const routes = { ...me, "GET /messes/m1/whatsapp/chats": { body: { items: [chat] } } };

describe("inbox", () => {
  it("opens a chat and sends a reply with its own id", async () => {
    const { calls } = installFakeApi({ ...routes, "GET /messes/m1/whatsapp/chats/c1": thread(), "POST /messes/m1/whatsapp/chats/c1/replies": { status: 201, body: { ...incoming, id: "r1", direction: "OUT", status: "SENT", body: "Yes" } } });
    await renderRouter(tree, { initialUrl: "/inbox" });
    await fireEvent.press(await screen.findByLabelText("Open chat with Ravi Kumar"));
    await fireEvent.changeText(await screen.findByLabelText("Reply"), "  Yes  ");
    await fireEvent.press(screen.getByText("Send"));
    await waitFor(() => expect(screen.getByLabelText("Reply").props.value).toBe(""));
    const sent = JSON.parse(String(calls.find((c) => c.key === "POST /messes/m1/whatsapp/chats/c1/replies")!.init.body));
    expect(sent.text).toBe("Yes");
    expect(sent.clientId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("keeps a refused reply in the box", async () => {
    installFakeApi({ ...routes, "GET /messes/m1/whatsapp/chats/c1": thread(), "POST /messes/m1/whatsapp/chats/c1/replies": { status: 201, body: { ...incoming, id: "r1", direction: "OUT", status: "FAILED" } } });
    await renderRouter(tree, { initialUrl: "/inbox" });
    await fireEvent.press(await screen.findByLabelText("Open chat with Ravi Kumar"));
    await fireEvent.changeText(await screen.findByLabelText("Reply"), "Yes");
    await fireEvent.press(screen.getByText("Send"));
    await waitFor(() => expect(screen.getByLabelText("Reply").props.value).toBe("Yes"));
  });

  it("says why no reply can be typed after 24 hours", async () => {
    installFakeApi({ ...routes, "GET /messes/m1/whatsapp/chats/c1": thread({ blocked: "WINDOW_CLOSED", until: null }) });
    await renderRouter(tree, { initialUrl: "/inbox" });
    await fireEvent.press(await screen.findByLabelText("Open chat with Ravi Kumar"));
    await screen.findByText(/only within 24 hours/);
    expect(screen.queryByLabelText("Reply")).toBeNull();
  });
});
