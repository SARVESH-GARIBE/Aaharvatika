import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../src/config/database.js";
import { createMockProvider, WhatsAppSendError } from "../../src/modules/whatsapp/provider.js";
import { singleSender } from "../../src/modules/whatsapp/senders.js";
import { recordingSenders } from "../../src/modules/whatsapp/sent-log.js";

function setup(createMany = vi.fn().mockResolvedValue({ count: 1 })) {
  const mock = createMockProvider();
  const onError = vi.fn();
  const senders = recordingSenders(singleSender(mock), { whatsAppChatMessage: { createMany } } as unknown as PrismaClient, onError);
  const send = async (m: Parameters<typeof mock.send>[0]) => (await senders.forMess("mess-1"))!.send(m, "key");
  const bodies = () => createMany.mock.calls.map((c) => c[0].data[0].body as string);
  return { mock, createMany, onError, send, bodies };
}
const to = "+919876500001";

describe("messages sent to students are kept for the inbox", () => {
  it("records what was sent, to whom, as an outgoing message", async () => {
    const { send, createMany } = setup();
    const accepted = await send({ kind: "STUDENT_INFO", to, messName: "Annapurna", text: "Annapurna: today's menu" });
    expect(createMany.mock.calls[0]![0].data[0]).toMatchObject({ messId: "mess-1", fromPhone: to, direction: "OUT", status: "SENT", body: "Annapurna: today's menu", providerMessageId: accepted.providerMessageId });
  });

  it("never keeps a meal pass token or a sign-in code", async () => {
    const { send, bodies } = setup();
    await send({ kind: "MEAL_PASS", to, messName: "Annapurna", mealName: "Lunch", date: "2027-01-02", token: "SECRET-TOKEN", validFrom: new Date(), validUntil: new Date(), timeZone: "UTC" });
    await send({ kind: "STUDENT_INFO", to, messName: "Annapurna", text: "Annapurna: your AaharVatika sign-in code is 481516. It works for 10 minutes, once." });
    expect(bodies()).toEqual(["Meal pass (QR code) for Lunch, 2027-01-02", "Annapurna: your AaharVatika sign-in code is ••••. It works for 10 minutes, once."]);
  });

  it("leaves out typed replies and the messwala's own answers", async () => {
    const { send, createMany } = setup();
    await send({ kind: "CHAT_REPLY", to, text: "hi" });
    await send({ kind: "OWNER_INFO", to, text: "revenue" });
    expect(createMany).not.toHaveBeenCalled();
  });

  it("records nothing when WhatsApp refuses, and a failed record does not fail the send", async () => {
    const refused = setup();
    refused.mock.failNext(new WhatsAppSendError("INVALID_RECIPIENT", false));
    await expect(refused.send({ kind: "STUDENT_INFO", to, messName: "A", text: "x" })).rejects.toThrow("INVALID_RECIPIENT");
    expect(refused.createMany).not.toHaveBeenCalled();

    const broken = setup(vi.fn().mockRejectedValue(new Error("db down")));
    await expect(broken.send({ kind: "STUDENT_INFO", to, messName: "A", text: "x" })).resolves.toHaveProperty("providerMessageId");
    expect(broken.onError).toHaveBeenCalledOnce();
  });
});
