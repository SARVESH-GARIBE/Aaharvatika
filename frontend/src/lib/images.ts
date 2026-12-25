/**
 * Every image the app uses, in one place. Files live in /public/images (served as-is, not bundled):
 *   food/          category photos (breakfast, thalis, dal, sabzi, …): illustrative only, never a real menu
 *   website/       sign-in hero; kitchen (kept for the future Kitchen Staff Interface, not used yet)
 *   empty-states/  pictures for "nothing here yet" (illustrations, an empty plate, students in a mess)
 * All are WebP, cropped to fixed ratios (food 4:3, website 16:9-ish, empty states 4:3).
 */
const base = `${import.meta.env.BASE_URL}images`;

export const IMAGES = {
  food: {
    breakfast: `${base}/food/breakfast.webp`,
    lunchThali: `${base}/food/lunch-thali.webp`,
    dinnerThali: `${base}/food/dinner-thali.webp`,
    curry: `${base}/food/curry.webp`,
    roti: `${base}/food/roti.webp`,
    rice: `${base}/food/rice.webp`,
    dal: `${base}/food/dal.webp`,
    sabzi: `${base}/food/sabzi.webp`,
  },
  website: {
    signInHero: `${base}/website/sign-in-hero.webp`,
    /** A traditional thali seen from above, cropped square around the plate: the sign-in / sign-up centrepiece. */
    loginThali: `${base}/website/login-thali.webp`,
    /** Reserved for the Kitchen Staff Interface (Step 7). */
    kitchen: `${base}/website/kitchen.webp`,
  },
  emptyStates: {
    noTemplates: `${base}/empty-states/no-templates.webp`,
    noStudents: `${base}/empty-states/no-students.webp`,
    /** Students eating in a mess hall: the Students "No students yet" state. */
    studentsMess: `${base}/empty-states/students-mess.webp`,
    /** An empty steel plate: the shared "nothing here yet" for staff, attendance, billing and closures. */
    emptyPlate: `${base}/empty-states/empty-plate.webp`,
  },
} as const;

/** A category photo for a meal type: only the three default meal types have one; others get a placeholder. */
export function mealImage(key: string | null | undefined): string | null {
  switch (key) {
    case "BREAKFAST":
      return IMAGES.food.breakfast;
    case "LUNCH":
      return IMAGES.food.lunchThali;
    case "DINNER":
      return IMAGES.food.dinnerThali;
    default:
      return null;
  }
}

const TEMPLATE_COVERS = [
  IMAGES.food.lunchThali,
  IMAGES.food.sabzi,
  IMAGES.food.dal,
  IMAGES.food.dinnerThali,
  IMAGES.food.curry,
  IMAGES.food.roti,
  IMAGES.food.rice,
  IMAGES.food.breakfast,
];

/**
 * A decorative cover for a template card. Templates have no photo of their own, so each gets one food
 * photo picked from its id: stable across visits, and different templates rarely share one.
 */
export function templateCover(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TEMPLATE_COVERS[hash % TEMPLATE_COVERS.length] as string;
}

/** A category photo for a meal, by its name (illustrative only, never the real menu). */
export function mealPhoto(name: string): string | null {
  const n = name.toLowerCase();
  if (n.includes("breakfast")) return IMAGES.food.breakfast;
  if (n.includes("lunch")) return IMAGES.food.lunchThali;
  if (n.includes("dinner")) return IMAGES.food.dinnerThali;
  return null;
}
