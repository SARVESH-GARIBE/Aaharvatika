import { createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import type { WhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createTestPrisma } from "./db.js";
import { call, fakeModel } from "./fake-model.js";

/**
 * One queue worker in its own OS process, for agent-queue-processes.test.ts. Scripted model, fake provider: nothing
 * leaves the machine. Talks to the parent by lines on stdout; starts on the first byte of stdin.
 *
 * argv: mode (drain | hang-model | hang-send), lease in ms.
 */
const [mode = "drain", lease = "90000"] = process.argv.slice(2);
const say = (line: string) => process.stdout.write(`${line}\n`);
const never = <T>() => new Promise<T>(() => {});
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
// An unresolved promise alone does not keep Node alive; the parent ends a hanging worker with SIGKILL.
setInterval(() => {}, 1_000);

const model = fakeModel(async () => {
  if (mode === "hang-model") {
    say("IN_MODEL");
    return never();
  }
  await pause(20);
  return call("my_dues");
}).model;

const provider: WhatsAppProvider = {
  name: "mock",
  enabled: true,
  async send(_message, jobId) {
    say(`SEND ${jobId}`);
    if (mode === "hang-send") return never();
    await pause(30);
    return { providerMessageId: `wamid.proc.${jobId}` };
  },
};

const prisma = createTestPrisma();
const queue = createAgentQueue(prisma, { model, leaseMs: Number(lease), timeoutMs: 3_600_000 });
say("READY");
process.stdin.once("data", () => {
  void (async () => {
    // Keep going while anything is waiting: another worker may hold the head of a conversation.
    do {
      await queue.run(provider, 1);
      await pause(5);
    } while ((await prisma.agentJob.count({ where: { status: "PENDING" } })) > 0);
    await prisma.$disconnect();
    say("DONE");
    process.exit(0);
  })().catch((err: unknown) => {
    say(`ERROR ${err instanceof Error ? err.message : "unknown"}`);
    process.exit(1);
  });
});
