import { describe, expect, it } from "vitest";
import { fit, pdfSafe, toPdf } from "../../src/shared/files/pdf-table.js";

const text = (b: Buffer) => b.toString("latin1");
const table = (rows: string[][], over = {}) => toPdf({ title: "Students - Test Mess", subtitle: ["Active students"], headers: ["Name", "Mobile"], rows, generated: "2026-12-28", ...over });

describe("pdf table", () => {
  it("is a well-formed PDF: header, trailer, and every cross-reference offset points at its object", () => {
    const pdf = table([["Asha", "+919876543210"]]);
    const s = text(pdf);
    expect(s.startsWith("%PDF-1.4")).toBe(true);
    expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
    expect(s.slice(start, start + 4)).toBe("xref");
    const entries = [...s.slice(start).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries.length).toBeGreaterThanOrEqual(6);
    entries.forEach((offset, i) => expect(s.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });

  it("states each stream's true length", () => {
    const s = text(table([["Asha", "+919876543210"]]));
    for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
      const from = m.index! + m[0].length;
      expect(s.slice(from + Number(m[1]), from + Number(m[1]) + "\nendstream".length)).toBe("\nendstream");
    }
  });

  it("shows the title, the subtitle, the headers and every row's text", () => {
    const s = text(table([["Asha Rao", "+919876543210"], ["Ravi", "+919876543211"]]));
    for (const t of ["Students - Test Mess", "Active students", "Name", "Mobile", "Asha Rao", "+919876543211", "Page 1 of 1"]) expect(s).toContain(t);
  });

  it("runs over onto more pages, with the header row and a page number on each", () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`Student ${i}`, `+9198765${String(i).padStart(5, "0")}`]);
    const s = text(table(rows));
    const pages = Number(/\/Count (\d+)/.exec(s)![1]);
    expect(pages).toBeGreaterThan(2);
    expect(s).toContain(`Page ${pages} of ${pages}`);
    expect(s).toContain("Student 119");
    expect([...s.matchAll(/\(Mobile\) Tj/g)]).toHaveLength(pages);
  });

  it("prints a note instead of an empty page body, and the footer lines", () => {
    const s = text(table([], { footer: ["Total (INR): 10.00"] }));
    expect(s).toContain("Nothing to list.");
    expect(s).toContain("Total \\(INR\\): 10.00");
  });

  it("writes brackets and backslashes safely, so a name cannot break the file", () => {
    const s = text(table([["A (b) \\ c", "x"]]));
    expect(s).toContain("(A \\(b\\) \\\\ c)");
  });

  it("keeps Latin letters, writes the rupee sign as Rs, and shows other scripts as ?", () => {
    expect(pdfSafe("José ₹500 – ok")).toBe("José Rs 500 - ok");
    expect(pdfSafe("आशा")).toBe("???");
    expect(pdfSafe("a\nb\tc")).toBe("a b c");
  });

  it("cuts a long cell to its column with an ellipsis, never beyond", () => {
    const cut = fit("A very long vendor name that does not fit".repeat(3), 60);
    expect(cut.endsWith("...")).toBe(true);
    expect(cut.length).toBeLessThan(30);
    expect(fit("Short", 60)).toBe("Short");
  });
});
