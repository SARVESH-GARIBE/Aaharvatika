import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { buildTestApp } from "../helpers/app.js";
import { buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The student session over REAL HTTPS (a throw-away self-signed certificate made at run time in the OS temp folder, never
 * kept). The app runs with the production cookie setting (cookieSecure: true), so the cookie is the `__Host-` one. Nothing
 * here changes a production cookie setting: it only starts the same app the way production does.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001";
const COOKIE = "__Host-aaharvatika_session";

let w: World;
let mock: MockWhatsAppProvider;
let server: https.Server;
let port: number;
let cert: string;
let seq = 0;

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: string }
const call = (method: string, path: string, opts: { cookie?: string; json?: unknown } = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const payload = opts.json === undefined ? undefined : JSON.stringify(opts.json);
    const req = https.request(
      { host: "127.0.0.1", port, path, method, ca: cert, servername: "localhost", headers: { ...(opts.cookie ? { Cookie: opts.cookie } : {}), ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) } },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });

async function requestCode(): Promise<string> {
  const t = new Date();
  await createWhatsAppService(prisma, { clock: () => t }).handleInbound({ providerMessageId: `wamid.https.${++seq}`, from: RAVI, text: "login" });
  await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => t }), { clock: () => t }).run();
  const sent = mock.sent.find((m) => m.kind === "STUDENT_INFO");
  const code = sent && sent.kind === "STUDENT_INFO" ? /\b(\d{6})\b/.exec(sent.text)?.[1] : undefined;
  if (!code) throw new Error("no code was sent");
  return code;
}
const setCookieOf = (r: Reply) => ([] as string[]).concat((r.headers["set-cookie"] as string[] | string | undefined) ?? []);

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  const dir = mkdtempSync(join(tmpdir(), "aaharvatika-https-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  cert = readFileSync(join(dir, "c.pem"), "utf8");
  const app = buildTestApp({ prisma, config: { cookieSecure: true } }).app;
  server = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert }, app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
}, 60_000);
afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("student session over HTTPS", () => {
  it("login sets the __Host- cookie with HttpOnly, Secure, SameSite=Lax, Path=/ and no Domain; no secret is in the body", async () => {
    const code = await requestCode();
    const res = await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code } });
    expect(res.status, res.body).toBe(200);
    const [cookie] = setCookieOf(res);
    expect(cookie).toBeDefined();
    expect(cookie!.startsWith(`${COOKIE}=`)).toBe(true);
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(cookie!, attr).toContain(attr);
    expect(cookie!.toLowerCase()).not.toContain("domain=");
    const token = cookie!.split(";")[0]!.split("=")[1]!;
    expect(res.body).not.toContain(token);
    expect(res.body).not.toContain(code);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("later requests carry the cookie; a refresh (a fresh GET) keeps the student signed in; no cookie means 401", async () => {
    const res = await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code: await requestCode() } });
    const cookie = setCookieOf(res)[0]!.split(";")[0]!;
    for (let i = 0; i < 2; i += 1) {
      const me = await call("GET", "/api/v1/student/me", { cookie });
      expect(me.status).toBe(200);
      expect(JSON.parse(me.body).memberships[0]).toMatchObject({ messId: w.messA });
    }
    expect((await call("GET", "/api/v1/student/me")).status).toBe(401);
    expect((await call("GET", "/api/v1/student/me", { cookie: `${COOKIE}=${"A".repeat(43)}` })).status).toBe(401);
  });

  it("the session never opens a staff route over HTTPS either", async () => {
    const cookie = setCookieOf(await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code: await requestCode() } }))[0]!.split(";")[0]!;
    for (const path of [`/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/fee-reminders`, "/api/v1/kitchen/today"]) {
      expect([403, 404], path).toContain((await call("GET", path, { cookie })).status);
    }
  });

  it("logout ends the session on the server and clears the cookie with the same attributes", async () => {
    const cookie = setCookieOf(await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code: await requestCode() } }))[0]!.split(";")[0]!;
    const out = await call("POST", "/api/v1/auth/logout", { cookie, json: {} });
    expect(out.status).toBe(204);
    const cleared = setCookieOf(out)[0]!;
    expect(cleared.startsWith(`${COOKIE}=;`)).toBe(true);
    expect(cleared).toContain("Secure");
    expect(cleared).toContain("HttpOnly");
    // The old cookie is dead even if someone kept it.
    expect((await call("GET", "/api/v1/student/me", { cookie })).status).toBe(401);
  });

  it("an expired session is refused (the page then goes back to student sign-in)", async () => {
    const cookie = setCookieOf(await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code: await requestCode() } }))[0]!.split(";")[0]!;
    // Age the session so it ended a second ago (a session cannot end before it began).
    await prisma.$executeRaw`UPDATE sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second'`;
    const me = await call("GET", "/api/v1/student/me", { cookie });
    expect(me.status).toBe(401);
    expect(JSON.parse(me.body).error.code).toBe("UNAUTHENTICATED");
  });

  it("only a hash of the session token is stored", async () => {
    const cookie = setCookieOf(await call("POST", "/api/v1/auth/student/login", { json: { phone: RAVI, code: await requestCode() } }))[0]!.split(";")[0]!;
    const token = cookie.split("=")[1]!;
    expect(JSON.stringify(await prisma.session.findMany())).not.toContain(token);
  });
});
