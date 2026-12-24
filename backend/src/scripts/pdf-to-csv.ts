/**
 * Turns the QA dataset PDF into the six CSV files (and one ZIP of them) the importer reads. The rows come from the PDF
 * through the same reader the PDF import uses; nothing is typed in or filled in. Writes files only; touches no database.
 *
 *   npx tsx src/scripts/pdf-to-csv.ts <input.pdf> <output folder>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { zipSync } from "fflate";
import { parseDemoRows } from "../modules/demo-import/demo-import.parser.js";
import { validateDemo } from "../modules/demo-import/demo-import.validate.js";
import { readPdfRows } from "../modules/demo-import/pdf-text.js";

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) {
  console.error("Usage: tsx src/scripts/pdf-to-csv.ts <input.pdf> <output folder>");
  process.exit(1);
}
const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (header: string[], rows: (string | number)[][]) => `${[header, ...rows].map((r) => r.map(cell).join(",")).join("\n")}\n`;
const rupees = (paise: number) => String(paise / 100);

const parsed = parseDemoRows(await readPdfRows(readFileSync(resolve(input))));
const v = validateDemo(parsed, new Date().toISOString().slice(0, 10), "00000000-0000-4000-8000-000000000000");
const errors = [...v.issues.filter((i) => i.severity === "ERROR")];
if (errors.length) {
  console.error(`The PDF has ${errors.length} problems; no files written:\n${errors.map((e) => `- ${e.message}`).join("\n")}`);
  process.exit(2);
}

const files: Record<string, string> = {
  "students.csv": csv(["student_id", "name", "joining_date", "monthly_fee"], parsed.students.map((s) => [s.id, s.name, s.joinedOn, rupees(s.feePaise ?? 0)])),
  "attendance.csv": csv(["student_id", "date", "status"], v.attendance.flatMap((a) => a.days.map((d, i) => [a.studentId, d.date, a.letters[i]!]))),
  "fees_payments.csv": csv(["student_id", "billing_month", "amount_due", "status", "amount_paid", "method"], v.payments.map((p) => [p.studentId, v.periodKey, rupees(p.chargePaise), p.paidPaise > 0 ? "PAID" : "PENDING", rupees(p.paidPaise), "CASH"])),
  "menu.csv": csv(["day", "breakfast", "lunch", "dinner"], parsed.menus.map((m) => [m.day, m.breakfast.join(", "), m.lunch.join(", "), m.dinner.join(", ")])),
  "expenses.csv": csv(["date", "description", "category", "amount", "payment_method"], parsed.expenses.map((e) => [e.date, e.description, e.category, rupees(e.amountPaise ?? 0), "CASH"])),
  "inventory.csv": csv(["code", "item", "quantity", "unit", "minimum", "expiry_date"], parsed.inventory.map((i) => [i.id, i.item, i.quantity, i.unit, i.minimum, i.expiresOn])),
};
mkdirSync(resolve(outDir), { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(resolve(outDir), name), text);
const zipName = `${basename(resolve(outDir))}.zip`;
writeFileSync(join(resolve(outDir), "..", zipName), zipSync(Object.fromEntries(Object.entries(files).map(([n, t]) => [n, new TextEncoder().encode(t)]))));
console.log(`Wrote ${Object.keys(files).length} CSV files to ${resolve(outDir)} and ${zipName} next to it.`);
for (const [name, text] of Object.entries(files)) console.log(`  ${name}: ${text.trim().split("\n").length - 1} rows`);
