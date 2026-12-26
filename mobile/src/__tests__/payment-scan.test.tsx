import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { camera, resetCameraMocks } from "../test/native-mocks";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(() => resetCameraMocks());

const ID = "11111111-1111-4111-8111-111111111111";
const ACC = `/messes/m1/billing/accounts/${ID}`;
const account = {
  body: {
    account: { memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 250000 },
    duePaise: 250000,
    creditPaise: 0,
    entries: [],
    payments: [],
    refunds: [],
  },
};
const today = { body: { mess: { id: "m1", name: "Annapurna" }, now: "", businessDate: "2026-12-26", timeZone: "Asia/Kolkata", date: "2026-12-26", plansInUse: false, meals: [], attention: [] } };
const todayPay = { "GET /messes/m1/billing/payments/today": { body: { businessDate: "2026-12-26", timeZone: "Asia/Kolkata", payments: { count: 0, amountPaise: 0 }, refunds: { count: 0, amountPaise: 0 } } } };
const base = { ...todayPay, "GET /auth/me": { body: messwalaMe }, "GET /messes/m1/today": today, [`GET ${ACC}`]: account };
const scan = (over: Record<string, unknown> = {}) => ({
  body: { status: "OK", draft: { amountPaise: 250000, receivedOn: "2026-12-20", reference: "412345678901", method: "UPI" }, warnings: [], ...over },
});
const body = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));

async function openScanner(routes: Record<string, unknown>) {
  const api = installFakeApi({ ...base, ...routes } as never);
  await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
  await fireEvent.press(await screen.findByLabelText("Record payment"));
  await fireEvent.press(await screen.findByLabelText("Scan payment proof"));
  return api;
}

describe("scan a payment proof (Android)", () => {
  it("takes a picture, fills the form, and records nothing until the owner presses Record", async () => {
    const { calls } = await openScanner({ [`POST ${ACC}/payments/check`]: { body: { matches: [] } }, [`POST ${ACC}/payments`]: { status: 201, body: { payment: { id: "p", amountPaise: 240000, possibleDuplicateOf: null }, entry: {} } }, "POST /messes/m1/billing/payment-scan": scan() });
    await fireEvent.press(await screen.findByLabelText("Take picture"));
    await screen.findByText("Check what was read");
    expect(camera.takePicture).toHaveBeenCalledTimes(1);
    expect(body(calls, "POST /messes/m1/billing/payment-scan")).toEqual({ mimeType: "image/jpeg", data: "AAAA" });
    expect((screen.getByLabelText("Amount (₹)") as unknown as { props: { value: string } }).props.value).toBe("2500.00");
    expect((screen.getByLabelText("Reference (optional)") as unknown as { props: { value: string } }).props.value).toBe("412345678901");
    expect(calls.some((c) => c.key === `POST ${ACC}/payments`)).toBe(false);

    await fireEvent.changeText(screen.getByLabelText("Amount (₹)"), "2400");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${ACC}/payments`)).toBe(true));
    expect(body(calls, `POST ${ACC}/payments`)).toEqual({ amountPaise: 240000, method: "UPI", reference: "412345678901", receivedOn: "2026-12-20" });
    const headers = new Headers(calls.find((c) => c.key === `POST ${ACC}/payments`)!.init.headers);
    expect(headers.get("Idempotency-Key")).toBeTruthy();
  });

  it("shows what was not found, and does not fill a date from the future", async () => {
    await openScanner({ "POST /messes/m1/billing/payment-scan": scan({ status: "PARTIAL", draft: { amountPaise: null, receivedOn: "2099-01-01", reference: null, method: null }, warnings: ["The amount could not be read. Enter it yourself."] }) });
    await fireEvent.press(await screen.findByLabelText("Take picture"));
    await screen.findByText("• The amount could not be read. Enter it yourself.");
    expect((screen.getByLabelText("Amount (₹)") as unknown as { props: { value: string } }).props.value).toBe("");
    expect((screen.getByLabelText("Received on (YYYY-MM-DD)") as unknown as { props: { value: string } }).props.value).toBe("2026-12-26");
  });

  it("after a network failure the same picture is sent again without retaking it", async () => {
    let attempt = 0;
    const { calls } = await openScanner({
      "POST /messes/m1/billing/payment-scan": () => (++attempt === 1 ? { status: 503, body: { error: { code: "SERVICE_UNAVAILABLE", message: "Try again" } } } : scan().body && { status: 200, body: scan().body }),
    });
    await fireEvent.press(await screen.findByLabelText("Take picture"));
    await fireEvent.press(await screen.findByLabelText("Send the picture again"));
    await screen.findByText("Check what was read");
    expect(camera.takePicture).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.key === "POST /messes/m1/billing/payment-scan")).toHaveLength(2);
  });

  it("a refused picture shows a message and leaves the form to be filled by hand", async () => {
    await openScanner({ "POST /messes/m1/billing/payment-scan": { status: 400, body: { error: { code: "INVALID_IMAGE", message: "That is not a readable photo" } } } });
    await fireEvent.press(await screen.findByLabelText("Take picture"));
    await screen.findByLabelText("Send the picture again");
    await fireEvent.press(screen.getByLabelText("Enter by hand"));
    await screen.findByLabelText("Amount (₹)");
  });

  it("an over-large picture is not sent", async () => {
    camera.takePicture.mockImplementation(async () => ({ base64: "A".repeat(6 * 1024 * 1024) }));
    const { calls } = await openScanner({});
    await fireEvent.press(await screen.findByLabelText("Take picture"));
    await screen.findByText("The picture is too large. Hold the phone a little further away and try again.");
    expect(calls.some((c) => c.key.endsWith("/payment-scan"))).toBe(false);
  });

  it("asks for the camera only when scanning is opened, and works by hand without it", async () => {
    camera.permission = { granted: false, canAskAgain: true };
    installFakeApi({ ...base } as never);
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Record payment"));
    await screen.findByLabelText("Amount (₹)");
    expect(camera.request).not.toHaveBeenCalled(); // opening the form never asks
    await fireEvent.press(screen.getByLabelText("Scan payment proof"));
    await screen.findByText("Camera needed");
    await fireEvent.press(screen.getByLabelText("Allow camera"));
    expect(camera.request).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText("Enter by hand"));
    await screen.findByLabelText("Amount (₹)");
  });

  it("the kitchen's QR scanner is unaffected by the camera mock change", async () => {
    installFakeApi({ "GET /auth/me": { body: { user: { id: "u2", email: "k@t.dev", name: "Cook" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "KITCHEN_STAFF" }] } }, "GET /kitchen/collections/summary": { body: { now: "", businessDate: "2026-12-26", timeZone: "Asia/Kolkata", date: "2026-12-26", meals: [] } } } as never);
    await renderRouter(tree, { initialUrl: "/kitchen-collect" });
    await screen.findByTestId("camera-view");
    expect(camera.onScan).not.toBeNull();
  });
});
