import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_LIMITS, createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { fakeModel } from "../helpers/fake-model.js";

/** The agent queue with workers that are separate OS processes sharing only the database. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const SCRIPT = fileURLToPath(new URL("../helpers/agent-worker-process.ts", import.meta.url));
const PEOPLE = ["+919876500001", "+919876500002", "+919876500009"];
let w: World;
let seq = 0;
const running: ChildProcessWithoutNullStreams[] = [];

beforeEach(async () => {
  w = await buildWorld(prisma);
  await prisma.mess.updateMany({ data: { assistantEnabled: true } });
}, 60_000);
afterEach(() => {
  for (const child of running.splice(0)) child.kill("SIGKILL");
});

async function queueJobs(perPerson: number, people = PEOPLE) {
  const roomy = { ...AGENT_LIMITS, perSenderPerMinute: 1_000, perSenderPerDay: 1_000 };
  const queue = createAgentQueue(prisma, { model: fakeModel(() => ({})).model, limits: roomy });
  for (let i = 0; i < perPerson; i++) {
    for (const from of people) {
      const messId = from === PEOPLE[2] ? w.messB : w.messA;
      expect(await queue.enqueue({ providerMessageId: `wamid.p.${++seq}`, from, text: "how much money is pending", messId })).toEqual({ outcome: "AGENT_QUEUED" });
    }
  }
}

function worker(mode: "drain" | "hang-model" | "hang-send", leaseMs = 90_000) {
  const child = spawn(process.execPath, ["--import", "tsx", SCRIPT, mode, String(leaseMs)], { env: process.env });
  running.push(child);
  const lines: string[] = [];
  let buffer = "";
  let errors = "";
  child.stderr.on("data", (d: Buffer) => (errors += d.toString()));
  child.stdout.on("data", (d: Buffer) => {
    buffer += d.toString();
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    lines.push(...parts);
  });
  const until = async (match: (line: string) => boolean) => {
    for (let i = 0; i < 2_000; i++) {
      if (lines.some(match)) return;
      if (child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`worker stopped or timed out: ${lines.join(" | ")} ${errors.slice(-500)}`);
  };
  const sends = () => lines.filter((l) => l.startsWith("SEND ")).map((l) => l.slice(5));
  return { child, lines, until, sends, go: () => child.stdin.write("go\n") };
}
const jobs = () => prisma.agentJob.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

describe("separate worker processes", () => {
  it("share the queue: every job claimed once, sent once, each person in order", async () => {
    await queueJobs(10);
    const workers = [worker("drain"), worker("drain"), worker("drain")];
    await Promise.all(workers.map((x) => x.until((l) => l === "READY")));
    expect(new Set(workers.map((x) => x.child.pid)).size).toBe(3);
    workers.forEach((x) => x.go());
    await Promise.all(workers.map((x) => x.until((l) => l === "DONE")));

    const all = workers.flatMap((x) => x.sends());
    const rows = await jobs();
    console.log(`processes ${workers.map((x) => x.child.pid).join(", ")} sent ${workers.map((x) => x.sends().length).join(" + ")} = ${all.length} of ${rows.length} jobs, ${new Set(all).size} distinct`);
    expect(all).toHaveLength(30);
    expect(new Set(all).size).toBe(30);
    expect(rows.every((j) => j.status === "COMPLETED" && j.attempts === 1)).toBe(true);
    expect(workers.filter((x) => x.sends().length > 0).length).toBeGreaterThan(1);
    // In order: a person's later job never finished before an earlier one.
    for (const userId of new Set(rows.map((j) => j.userId))) {
      const finished = rows.filter((j) => j.userId === userId).map((j) => j.finishedAt!.getTime());
      expect(finished).toEqual([...finished].sort((a, b) => a - b));
    }
  }, 60_000);

  it("a worker killed while asking the model: the job waits out the lease, then is answered once", async () => {
    await queueJobs(1, [PEOPLE[0]!]);
    const dead = worker("hang-model", 3_000);
    await dead.until((l) => l === "READY");
    dead.go();
    await dead.until((l) => l === "IN_MODEL");
    dead.child.kill("SIGKILL");
    expect(await jobs()).toMatchObject([{ status: "PROCESSING", attempts: 1 }]);
    await new Promise((r) => setTimeout(r, 3_200));

    const next = worker("drain");
    await next.until((l) => l === "READY");
    next.go();
    await next.until((l) => l === "DONE");
    // The first pass returns the job to the queue, and the same run answers it.
    expect(next.sends()).toHaveLength(1);
    expect(await jobs()).toMatchObject([{ status: "COMPLETED", attempts: 2 }]);
    console.log("killed mid-model: recovered after the lease, 1 send, attempts 2");
  }, 60_000);

  it("a worker killed while sending: recorded as uncertain and never sent again", async () => {
    await queueJobs(1, [PEOPLE[0]!]);
    const dead = worker("hang-send", 3_000);
    await dead.until((l) => l === "READY");
    dead.go();
    await dead.until((l) => l.startsWith("SEND "));
    dead.child.kill("SIGKILL");

    // While the lease stands, another process leaves it alone.
    const early = worker("drain");
    await early.until((l) => l === "READY");
    early.go();
    await early.until((l) => l === "DONE");
    expect(early.sends()).toEqual([]);
    expect(await jobs()).toMatchObject([{ status: "PROCESSING" }]);

    await new Promise((r) => setTimeout(r, 3_200));
    const later = worker("drain");
    await later.until((l) => l === "READY");
    later.go();
    await later.until((l) => l === "DONE");
    expect(later.sends()).toEqual([]);
    expect(await jobs()).toMatchObject([{ status: "UNCERTAIN", lastError: "SEND_UNCONFIRMED", attempts: 1, message: null }]);
    console.log("killed mid-send: UNCERTAIN / SEND_UNCONFIRMED, 0 further sends");
  }, 60_000);
});
