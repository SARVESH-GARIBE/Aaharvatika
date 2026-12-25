import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StudentQrPanel } from "./StudentQrPanel";
import { getStudentQr, reissueStudentQr } from "./student-qr.api";

vi.mock("./student-qr.api", () => ({ getStudentQr: vi.fn(), reissueStudentQr: vi.fn() }));

const answer = (token: string, rows: string[]) => ({ studentName: "Ravi", token, qr: { size: rows.length, rows }, createdAt: "2027-01-01T00:00:00.000Z" });
const panel = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StudentQrPanel messId="m" studentId="s" studentName="Ravi" />
    </QueryClientProvider>,
  );

describe("StudentQrPanel", () => {
  beforeEach(() => vi.resetAllMocks());

  it("asks for the code only when the messwala wants to see it", async () => {
    vi.mocked(getStudentQr).mockResolvedValue(answer("AVS1.one", ["10", "01"]));
    panel();
    expect(getStudentQr).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Show QR code" }));
    expect(await screen.findByRole("img", { name: "QR code for Ravi" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });

  it("makes a new code only after confirming", async () => {
    vi.mocked(getStudentQr).mockResolvedValue(answer("AVS1.one", ["10", "01"]));
    vi.mocked(reissueStudentQr).mockResolvedValue(answer("AVS1.two", ["01", "10"]));
    panel();
    await userEvent.click(screen.getByRole("button", { name: "Show QR code" }));
    await userEvent.click(await screen.findByRole("button", { name: "New code" }));
    expect(reissueStudentQr).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Make new code" }));
    expect(reissueStudentQr).toHaveBeenCalledWith("m", "s");
  });
});
