/**
 * SKIP and CUSTOMIZE: the two meal requests a student can make in plain keywords, with no AI involved.
 *
 *   SKIP [meal] [TODAY|TOMORROW]
 *   CUSTOMIZE [meal] [TODAY|TOMORROW] <what you want changed>
 *
 * This file only reads the words. Whether the request is allowed (meal published, cut-off, plan, billing, limits) is
 * decided by the meal-request service, the same one the AI assistant and the web app use. Nothing here changes anything.
 */
export type RequestDay = "today" | "tomorrow";

const TOMORROW = new Set(["tomorrow", "kal", "udya", "उद्या", "कल"]);
const TODAY = new Set(["today", "aaj", "aj", "आज"]);

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);
const norm = (w: string) => w.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

export interface RequestArgs {
  day: RequestDay;
  /** The words that are left once the day is taken out (the meal name and, for CUSTOMIZE, the wish). */
  rest: string;
}

/** The day is the last TODAY/TOMORROW word anywhere in the message; the default is today. */
export function readDay(args: string): RequestArgs {
  const all = words(args);
  let day: RequestDay = "today";
  const kept: string[] = [];
  for (const w of all) {
    const n = norm(w);
    if (TOMORROW.has(n)) day = "tomorrow";
    else if (TODAY.has(n)) day = "today";
    else kept.push(w);
  }
  return { day, rest: kept.join(" ") };
}

/**
 * Finds the meal named in `rest` among the mess's own meal names (whole words, any case) and returns it with the text
 * that is left. null when no meal, or more than one different meal, is named: the student is asked, never guessed for.
 */
export function pickNamedMeal<T extends { name: string }>(rest: string, meals: readonly T[]): { meal: T; left: string } | null {
  const tokens = words(rest);
  const hits = meals.flatMap((meal) => {
    const name = words(meal.name).map(norm);
    if (name.length === 0) return [];
    for (let i = 0; i + name.length <= tokens.length; i += 1) {
      if (name.every((n, j) => norm(tokens[i + j] ?? "") === n)) return [{ meal, from: i, length: name.length }];
    }
    return [];
  });
  if (hits.length !== 1) return null;
  const hit = hits[0]!;
  return { meal: hit.meal, left: [...tokens.slice(0, hit.from), ...tokens.slice(hit.from + hit.length)].join(" ") };
}
