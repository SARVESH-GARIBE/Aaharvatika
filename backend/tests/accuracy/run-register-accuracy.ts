/**
 * Measures the register reader on the synthetic test set. Run from backend/:
 *   npx tsx tests/accuracy/run-register-accuracy.ts            (old vs new, every condition)
 *   npx tsx tests/accuracy/run-register-accuracy.ts psm        (page-segmentation modes compared, cleaned copy only)
 *   npx tsx tests/accuracy/run-register-accuracy.ts strategies (each preprocessing strategy alone)
 * Local only: Tesseract runs on this machine, nothing is sent anywhere. SYNTHETIC data: see register-synthetic.ts.
 */
import { writeFileSync } from "node:fs";
import { createTesseractOcr, type OcrPageMode } from "../../src/modules/expenses/receipt-ocr.js";
import { readRegisterImages, type RegisterPlan } from "../../src/modules/student-import/register-ocr.js";
import type { RegisterStrategy } from "../../src/modules/student-import/register-image.js";
import { FIELDS, overall, pct, readNew, readOld, score, type Score } from "../helpers/register-accuracy.js";
import { conditions } from "../helpers/register-synthetic.js";

const ocr = createTesseractOcr({ timeoutMs: 120_000 });
const mode = process.argv[2] ?? "compare";

const row = (name: string, s: Score) => {
  const o = overall(s);
  return `${name.padEnd(40)} ${FIELDS.map((f) => `${String(pct(s[f].correct, s[f].total)).padStart(5)}%`).join(" ")}  | all ${String(o.accuracy).padStart(5)}%  silent ${String(o.silent).padStart(2)}  rows ${s.rows}`;
};
const header = `${"condition".padEnd(40)} ${FIELDS.map((f) => f.slice(0, 5).padStart(6)).join(" ")}  |`;

async function compare() {
  const out: string[] = [];
  const all = conditions();
  let oldSum = 0;
  let newSum = 0;
  let oldSilent = 0;
  let newSilent = 0;
  let total = 0;
  const perField = { old: Object.fromEntries(FIELDS.map((f) => [f, [0, 0]])) as Record<string, number[]>, new: Object.fromEntries(FIELDS.map((f) => [f, [0, 0]])) as Record<string, number[]> };
  out.push("OLD reader (plain text of the untouched image)", header);
  const olds: Score[] = [];
  const news: Score[] = [];
  for (const c of all) {
    const image = await c.make();
    const t0 = Date.now();
    const o = score(await readOld(image, ocr).catch(() => []), undefined, false);
    olds.push(o);
    const t1 = Date.now();
    const n = score(await readNew(image, ocr), undefined, true);
    news.push(n);
    process.stderr.write(`${c.name}: old ${t1 - t0} ms, new ${Date.now() - t1} ms\n`);
  }
  all.forEach((c, i) => out.push(row(c.name, olds[i]!)));
  out.push("", "NEW reader (cleaned copies, word positions, confidence)", header);
  all.forEach((c, i) => out.push(row(c.name, news[i]!)));
  for (const [i] of all.entries()) {
    for (const f of FIELDS) {
      perField.old[f]![0]! += olds[i]![f].correct;
      perField.old[f]![1]! += olds[i]![f].total;
      perField.new[f]![0]! += news[i]![f].correct;
      perField.new[f]![1]! += news[i]![f].total;
    }
    oldSum += overall(olds[i]!).accuracy;
    newSum += overall(news[i]!).accuracy;
    oldSilent += overall(olds[i]!).silent;
    newSilent += overall(news[i]!).silent;
    total += overall(news[i]!).total;
  }
  out.push("", "Field-level accuracy over all conditions (correct / expected):");
  for (const f of FIELDS) out.push(`  ${f.padEnd(12)} old ${String(pct(perField.old[f]![0]!, perField.old[f]![1]!)).padStart(5)}%   new ${String(pct(perField.new[f]![0]!, perField.new[f]![1]!)).padStart(5)}%`);
  out.push(`  ${"mean".padEnd(12)} old ${(oldSum / all.length).toFixed(1).padStart(5)}%   new ${(newSum / all.length).toFixed(1).padStart(5)}%`);
  out.push(`  wrong values nothing would hold back for checking: old ${oldSilent} of ${total}, new ${newSilent} of ${total}`);
  const text = out.join("\n");
  console.log(text);
  if (process.argv[3]) writeFileSync(process.argv[3], text + "\n");
}

async function variants(label: string, plans: { name: string; plan: RegisterPlan }[]) {
  console.log(label);
  console.log(`${"plan".padEnd(40)} mean accuracy   silent   time`);
  const images = await Promise.all(conditions().map(async (c) => ({ c, image: await c.make() })));
  for (const { name, plan } of plans) {
    let sum = 0;
    let silent = 0;
    const t0 = Date.now();
    for (const { image } of images) {
      const s = score(await readRegisterImages([image], ocr, [], plan).catch(() => []), undefined, true);
      sum += overall(s).accuracy;
      silent += overall(s).silent;
    }
    console.log(`${name.padEnd(40)} ${(sum / images.length).toFixed(1).padStart(8)}%   ${String(silent).padStart(5)}   ${Math.round((Date.now() - t0) / 1000)} s`);
  }
}

const plan = (strategies: RegisterPlan["strategies"], modes: OcrPageMode[]): RegisterPlan => ({ strategies, modes, budgetMs: 600_000 });
// A plan that never stops early: each is measured on its own, not as part of the fallback chain.
const only = (s: RegisterStrategy | "original", m: OcrPageMode) => plan([s], [m]);

if (mode === "psm") {
  await variants("Page-segmentation modes (one attempt each, no fallback, cleaned 'enhanced' copy)", (["auto", "column", "block", "sparse"] as OcrPageMode[]).map((m) => ({ name: `enhanced / ${m}`, plan: only("enhanced", m) })));
} else if (mode === "strategies") {
  await variants("Preprocessing strategies (one attempt each, no fallback, mode auto)", (["original", "enhanced", "clean", "rectified"] as const).map((s) => ({ name: `${s} / auto`, plan: only(s, "auto") })));
} else {
  await compare();
}
