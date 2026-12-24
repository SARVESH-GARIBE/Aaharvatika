import { render, screen } from "@testing-library/react-native";
import { EmptyState, Illustration } from "../ui/components";
import { Icon } from "../ui/Icon";
import { mealArt, type IllustrationName } from "../ui/Illustration";

const { existsSync, readdirSync, statSync, readFileSync } = jest.requireActual<{
  existsSync: (p: string) => boolean;
  readdirSync: (d: string) => string[];
  statSync: (p: string) => { size: number };
  readFileSync: (p: string, e: string) => string;
}>("fs");

const dir = "assets/illustrations";
const names = ["thali", "chai", "tiffin", "roti-dal", "bowl", "empty-plate", "cooking-pot"];

describe("illustration assets", () => {
  it("ships the whole set as small WebP files, each with its SVG source", () => {
    for (const n of names) {
      expect(existsSync(`${dir}/${n}.webp`)).toBe(true);
      expect(existsSync(`${dir}/src/${n}.svg`)).toBe(true);
      expect(statSync(`${dir}/${n}.webp`).size).toBeLessThan(40 * 1024);
    }
    const total = readdirSync(dir).filter((f) => f.endsWith(".webp")).reduce((sum, f) => sum + statSync(`${dir}/${f}`).size, 0);
    expect(total).toBeLessThan(120 * 1024); // the whole set stays light
  });

  it("has no unused picture: every file in the folder is part of the set", () => {
    expect(readdirSync(dir).filter((f) => f.endsWith(".webp")).sort()).toEqual(names.map((n) => `${n}.webp`).sort());
  });

  it("is drawn art, not photographs or embedded bitmaps", () => {
    for (const n of names) expect(readFileSync(`${dir}/src/${n}.svg`, "utf8")).not.toMatch(/<image\b|data:image/);
  });

  it("ships the rounded icon set with its sources", () => {
    for (const n of ["today", "students", "billing", "more", "chevron", "search", "check"]) {
      expect(existsSync(`assets/icons/${n}.png`)).toBe(true);
      expect(existsSync(`assets/icons/src/${n}.svg`)).toBe(true);
      expect(statSync(`assets/icons/${n}.png`).size).toBeLessThan(8 * 1024);
    }
  });
});

describe("illustrations and icons in the interface", () => {
  const hidden = { includeHiddenElements: true } as const;

  it("are decorative: hidden from screen readers, so they add no spoken noise", async () => {
    await render(
      <>
        <Illustration name="thali" width={100} />
        <Icon name="today" />
      </>,
    );
    for (const id of ["illustration-thali", "icon-today"]) {
      const img = screen.getByTestId(id, hidden);
      expect(img.props.accessibilityElementsHidden).toBe(true);
      expect(img.props.importantForAccessibility).toBe("no");
    }
  });

  it("keep their proportions from the width alone", async () => {
    await render(<Illustration name="emptyPlate" width={160} />);
    expect(screen.getByTestId("illustration-emptyPlate", hidden).props.style).toMatchObject({ width: 160, height: 128 });
  });

  it("an icon takes its colour from the tint, so one set serves every state", async () => {
    await render(<Icon name="check" size={20} color="#c74732" />);
    expect(screen.getByTestId("icon-check", hidden).props.style).toMatchObject({ width: 20, height: 20, tintColor: "#c74732" });
  });

  it("an empty state shows its picture only when asked, and keeps its words either way", async () => {
    const withArt = await render(<EmptyState art="emptyPlate" text="No students yet." />);
    expect(screen.queryAllByTestId("illustration-emptyPlate", hidden)).toHaveLength(1);
    expect(screen.getByText("No students yet.")).toBeTruthy();
    await withArt.unmount();
    await render(<EmptyState text="Nothing here." />);
    expect(screen.queryAllByTestId(/^illustration-/, hidden)).toHaveLength(0);
    expect(screen.getByText("Nothing here.")).toBeTruthy();
  });

  it("chooses a meal's picture from its name, and falls back to the rice bowl", () => {
    const cases: [string, IllustrationName][] = [
      ["Breakfast", "chai"],
      ["Morning Nashta", "chai"],
      ["Lunch", "tiffin"],
      ["Tiffin", "tiffin"],
      ["Dinner", "rotiDal"],
      ["Night meal", "rotiDal"],
      ["Special thali", "bowl"],
      ["", "bowl"],
    ];
    for (const [name, art] of cases) expect(mealArt(name)).toBe(art);
  });
});
