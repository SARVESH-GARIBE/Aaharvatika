import { describe, expect, it } from "vitest";
import { parseStudentCsv } from "./csv";

describe("student CSV reading (the server validates every row)", () => {
  it("reads a header in any column order, quotes, CRLF and a BOM; skips blank lines; keeps line numbers", () => {
    const text = '﻿phone,name\r\n98765 43210,"Kumar, Ravi"\r\n\r\n"+91 98765 43211","Priya ""P"" Sharma"\r\n';
    expect(parseStudentCsv(text)).toEqual({
      rows: [
        { line: 2, name: "Kumar, Ravi", phone: "98765 43210" },
        { line: 4, name: 'Priya "P" Sharma', phone: "+91 98765 43211" },
      ],
      problems: [],
      error: null,
    });
  });

  it("without a header the columns are name, phone; a row without both fields is reported, not dropped", () => {
    const r = parseStudentCsv("Ravi,9876543210\nOnly a name\nMeena,9876543212");
    expect(r.rows.map((x) => x.line)).toEqual([1, 3]);
    expect(r.problems).toEqual([{ line: 2, status: "FAILED", code: "MALFORMED_ROW", message: "Needs a name and a phone number", studentId: null }]);
  });

  it("explains an empty file, a header without the columns and an oversized file", () => {
    expect(parseStudentCsv("name,phone\n").error).toBe("The file has no student rows.");
    expect(parseStudentCsv("name,mobile\nRavi,98765").error).toMatch(/must have a “name” and a “phone” column/);
    expect(parseStudentCsv(`name,phone\n${"A,9876543210\n".repeat(5001)}`).error).toMatch(/At most 5000/);
  });
});
