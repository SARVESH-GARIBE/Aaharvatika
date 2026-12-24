import { Image } from "react-native";

/**
 * The Aaharvatika illustration set: flat, friendly Indian-food art in terracotta, ivory and cream (no photographs).
 * Small WebP files bundled with the app; sources are in assets/illustrations/src/*.svg. All are decorative.
 */
export type IllustrationName = "thali" | "chai" | "tiffin" | "rotiDal" | "bowl" | "emptyPlate" | "cookingPot";

const ART: Record<IllustrationName, { source: number; ratio: number }> = {
  thali: { source: require("../../assets/illustrations/thali.webp"), ratio: 1 },
  chai: { source: require("../../assets/illustrations/chai.webp"), ratio: 1 },
  tiffin: { source: require("../../assets/illustrations/tiffin.webp"), ratio: 1 },
  rotiDal: { source: require("../../assets/illustrations/roti-dal.webp"), ratio: 1 },
  bowl: { source: require("../../assets/illustrations/bowl.webp"), ratio: 1 },
  emptyPlate: { source: require("../../assets/illustrations/empty-plate.webp"), ratio: 200 / 160 },
  cookingPot: { source: require("../../assets/illustrations/cooking-pot.webp"), ratio: 200 / 160 },
};

/** `width` in dp; the height follows the picture's own proportions. */
export function Illustration({ name, width }: { name: IllustrationName; width: number }) {
  const a = ART[name];
  return (
    <Image
      testID={`illustration-${name}`}
      source={a.source}
      accessibilityElementsHidden
      importantForAccessibility="no"
      accessibilityIgnoresInvertColors
      fadeDuration={0}
      resizeMode="contain"
      style={{ width, height: width / a.ratio }}
    />
  );
}

/** The picture for a meal, chosen from its name (names are the owner's own words); any other meal gets the rice bowl. */
export function mealArt(mealName: string): IllustrationName {
  const n = mealName.toLowerCase();
  if (/(breakfast|nashta|nasta|morning|tea|chai|snack)/.test(n)) return "chai";
  if (/(lunch|tiffin|afternoon|brunch)/.test(n)) return "tiffin";
  if (/(dinner|supper|night|evening)/.test(n)) return "rotiDal";
  return "bowl";
}
