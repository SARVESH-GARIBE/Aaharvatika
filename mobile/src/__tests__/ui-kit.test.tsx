import { fireEvent, render, screen } from "@testing-library/react-native";
import { Avatar, Button, Chip, EmptyState, ErrorState, Field, ListRow, MessChips, SearchField, StatTile } from "../ui/components";
import { colors, TOUCH } from "../ui/theme";

const { readdirSync, readFileSync, statSync } = jest.requireActual<{ readdirSync: (d: string) => string[]; readFileSync: (f: string, e: string) => string; statSync: (p: string) => { isDirectory: () => boolean } }>("fs");
const { join } = jest.requireActual<{ join: (...p: string[]) => string }>("path");
const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

describe("brand tokens", () => {
  it("uses terracotta on warm ivory", () => {
    expect(colors.brand600).toBe("#c74732");
    expect(colors.canvas).toBe("#faf4e6");
    expect(colors.surface).toBe("#ffffff");
  });
});

describe("shared components", () => {
  it("a button has a 48dp touch target, a name, and does nothing while busy", async () => {
    const press = jest.fn();
    await render(<Button label="Save" onPress={press} busy />);
    const b = screen.getByRole("button", { name: "Save" });
    expect(flat(b.props.style).minHeight).toBe(TOUCH);
    await fireEvent.press(b);
    expect(press).not.toHaveBeenCalled();
  });

  it("a chip reports whether it is selected and is pressable", async () => {
    const press = jest.fn();
    await render(<Chip label="Active" on onPress={press} />);
    const c = screen.getByRole("button", { name: "Active" });
    expect(c.props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(c);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("a password field hides its text until Show is pressed", async () => {
    await render(<Field label="Password" reveal value="secret" onChangeText={() => undefined} />);
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(false);
    expect(screen.getByRole("button", { name: "Hide password" })).toBeTruthy();
  });

  it("a field shows its error in place of the hint", async () => {
    await render(<Field label="Amount" hint="In rupees" error="Enter an amount" />);
    expect(screen.getByText("Enter an amount")).toBeTruthy();
    expect(screen.queryByText("In rupees")).toBeNull();
  });

  it("a stat tile is read out as one label and value", async () => {
    await render(<StatTile label="Outstanding" value="₹1,200" />);
    expect(screen.getByLabelText("Outstanding ₹1,200")).toBeTruthy();
  });

  it("a list row is a named button; its name overrides the title", async () => {
    const press = jest.fn();
    await render(<ListRow title="Asha" subtitle="+91 98765 43210" accessibilityLabel="Open Asha" onPress={press} leading={<Avatar name="Asha" />} />);
    await fireEvent.press(screen.getByRole("button", { name: "Open Asha" }));
    expect(press).toHaveBeenCalled();
    expect(screen.getByText("A", { includeHiddenElements: true })).toBeTruthy(); // avatar initial (decorative, hidden from screen readers)
  });

  it("the mess chooser appears only for owners with more than one mess", async () => {
    const a = { messId: "a", messName: "Annapurna", messStatus: "ACTIVE", role: "MESSWALA" } as const;
    const b = { messId: "b", messName: "Bhojan", messStatus: "ACTIVE", role: "MESSWALA" } as const;
    const pick = jest.fn();
    const one = await render(<MessChips messes={[a]} activeId="a" onPick={pick} />);
    expect(one.toJSON()).toBeNull();
    await one.unmount();
    await render(<MessChips messes={[a, b]} activeId="a" onPick={pick} />);
    await fireEvent.press(screen.getByRole("button", { name: "Switch to Bhojan" }));
    expect(pick).toHaveBeenCalledWith("b");
  });

  it("search, empty and error states carry their words and the request reference", async () => {
    const retry = jest.fn();
    await render(
      <>
        <SearchField label="Search students" placeholder="Search by name or phone" value="" onChangeText={() => undefined} />
        <EmptyState text="No students yet." />
        <ErrorState title="Could not load" message="Network down" requestId="req-1" onRetry={retry} />
      </>,
    );
    expect(screen.getByLabelText("Search students")).toBeTruthy();
    expect(screen.getByText("No students yet.")).toBeTruthy();
    expect(screen.getByText("Reference: req-1")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });
});

describe("mobile rules", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f: string) => (statSync(join(dir, f)).isDirectory() ? (f === "__tests__" ? [] : files(join(dir, f))) : /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [join(dir, f)] : []));
  const source = [...files("src"), ...files("app")].map((f) => readFileSync(f, "utf8")).join("\n");

  it("has no chart or graph library (the mobile app shows numbers only)", async () => {
    expect(source).not.toMatch(/react-native-svg|victory|chart-kit|react-native-chart|echarts|recharts|react-native-gifted-charts/i);
  });
  it("has no dark theme and no approval wording", async () => {
    expect(source).not.toMatch(/useColorScheme|Appearance\./);
    expect(source).not.toMatch(/Awaiting approval|waiting for approval/i);
  });
  it("writes the brand with a lowercase v", async () => {
    expect(source).not.toMatch(/AaharVatika|Aaharvatika\b.{0,0}[A-Z]atika/);
    expect(source).not.toMatch(/AaharVatika/);
  });
});
