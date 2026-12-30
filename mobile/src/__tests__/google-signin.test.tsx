import { waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { googleAuth } from "../test/native-mocks";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { tree } from "../test/tree";

const NO_SESSION = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } };
const TOKEN = "t".repeat(150);

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const mockIds = { webClientId: undefined as string | undefined, androidClientId: undefined as string | undefined };
jest.mock("../auth/google-config", () => ({
  googleClientIds: () => mockIds,
  googleConfigured: () => Boolean(mockIds.webClientId || mockIds.androidClientId),
}));
const WEB = "web.apps.googleusercontent.com";

describe("Continue with Google", () => {
  afterEach(() => {
    mockIds.webClientId = undefined;
    mockIds.androidClientId = undefined;
    googleAuth.response = null;
    googleAuth.promptAsync.mockClear();
  });

  it("shows no Google button when this build has no client id", async () => {
    const { calls } = installFakeApi({ "GET /auth/me": NO_SESSION });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    expect(screen.queryByLabelText("Continue with Google")).toBeNull();
    expect(calls.some((c) => c.key === "GET /auth/google/config")).toBe(false);
  });

  it("hides the button when the server has Google switched off", async () => {
    mockIds.webClientId = WEB;
    installFakeApi({ "GET /auth/me": NO_SESSION, "GET /auth/google/config": { status: 200, body: { enabled: false } } });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Email");
    await waitFor(() => expect(screen.queryByLabelText("Continue with Google")).toBeNull());
  });

  it("sends only the ID token to the server after Google succeeds, then opens the app", async () => {
    mockIds.webClientId = WEB;
    let signedIn = false;
    googleAuth.response = { type: "success", params: { id_token: TOKEN } };
    const { calls } = installFakeApi({
      "GET /auth/me": () => (signedIn ? { status: 200, body: messwalaMe } : NO_SESSION),
      "GET /auth/google/config": { status: 200, body: { enabled: true } },
      "POST /auth/google": () => ((signedIn = true), { status: 200, body: messwalaMe }),
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await waitFor(() => expect(calls.some((c) => c.key === "POST /auth/google")).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.key === "POST /auth/google")!.init.body));
    expect(sent).toEqual({ idToken: TOKEN });
  });

  it("does nothing when the person cancels Google's prompt", async () => {
    mockIds.webClientId = WEB;
    googleAuth.response = { type: "dismiss" };
    const { calls } = installFakeApi({ "GET /auth/me": NO_SESSION, "GET /auth/google/config": { status: 200, body: { enabled: true } } });
    await renderRouter(tree, { initialUrl: "/login" });
    await screen.findByLabelText("Continue with Google");
    expect(calls.some((c) => c.key === "POST /auth/google")).toBe(false);
    expect(screen.getByLabelText("Email")).toBeTruthy();
  });
});
