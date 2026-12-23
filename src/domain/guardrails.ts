import type { Constraints, Diet, Dish } from "./types.js";

/** Allergens that the catalogue labels. Anything else can be stored, but can't be checked against a dish. */
export const TRACKED_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish", "fish"];

const ALLERGEN_ALIASES: Record<string, string[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], butter: ["dairy"], ghee: ["dairy"], doodh: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], groundnut: ["peanut"], moongfali: ["peanut"], mungfali: ["peanut"],
  nut: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"], kaju: ["tree_nut"], badam: ["tree_nut"],
  egg: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"], crustacean: ["shellfish"],
  fish: ["fish"], seafood: ["shellfish", "fish"],
};

/** Every word that names an allergen, longest first, for finding them in free text. */
export const ALLERGEN_WORDS = Object.keys(ALLERGEN_ALIASES).map((w) => w.replace("_", " ")).sort((a, b) => b.length - a.length);

export function normaliseAllergen(raw: string): string[] {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/_?(allergy|free)$/, "");
  if (!key) return [];
  const singular = key.replace(/s$/, "");
  return ALLERGEN_ALIASES[key] ?? ALLERGEN_ALIASES[singular] ?? [key];
}

export function normaliseAllergens(raw: readonly string[]): string[] {
  return [...new Set(raw.flatMap(normaliseAllergen))].sort();
}

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg", pureveg: "veg", shakahari: "veg",
  jain: "jain",
  egg: "eggetarian", eggetarian: "eggetarian", eggitarian: "eggetarian", ovovegetarian: "eggetarian",
  nonveg: "nonveg", nonvegetarian: "nonveg", any: "nonveg",
};

export function normaliseDiet(raw: string): Diet | null {
  return DIET_ALIASES[raw.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** A chat can make a diet stricter, never looser. */
export const stricterDiet = (a: Diet, b: Diet | null | undefined): Diet => (b && STRICTNESS[b] > STRICTNESS[a] ? b : a);

/**
 * Backstop for a missing label: a dish whose name states an ingredient is treated as containing it.
 * It only ever adds allergens to the labelled ones.
 */
const NAME_IMPLIES: [RegExp, string][] = [
  [/\b(paneer|butter|makhani|cheese|kheer|rasmalai|lassi|custard)\b/i, "dairy"],
  [/\b(peanut|groundnut|kung pao)\b/i, "peanut"],
  [/\b(cashew|almond|kaju|badam|pista)\b/i, "tree_nut"],
  [/\begg\b/i, "egg"],
  [/\b(prawn|crab|shrimp|lobster)\b/i, "shellfish"],
  [/\bfish\b/i, "fish"],
];

export function dishAllergens(dish: Pick<Dish, "name" | "allergens">): string[] {
  const implied = NAME_IMPLIES.filter(([pattern]) => pattern.test(dish.name)).map(([, allergen]) => allergen);
  return [...new Set([...dish.allergens, ...implied])];
}

export interface Violation {
  code: "ALLERGEN" | "DIET";
  message: string;
}

/** The one place that decides if a dish may be served to a user. Search, menu, cart, preview and order all call it. */
export function violations(dish: Dish, who: Constraints): Violation[] {
  const found: Violation[] = [];
  const hits = dishAllergens(dish).filter((a) => who.allergens.includes(a));
  if (hits.length) found.push({ code: "ALLERGEN", message: `contains ${hits.join(", ").replace(/_/g, " ")}` });
  const dietOk =
    who.diet === "nonveg" ||
    (who.diet === "eggetarian" && dish.veg_type !== "nonveg") ||
    (who.diet === "veg" && dish.veg_type === "veg") ||
    (who.diet === "jain" && dish.veg_type === "veg" && dish.jain_friendly);
  if (!dietOk) {
    found.push({ code: "DIET", message: who.diet === "jain" && dish.veg_type === "veg" ? "is not Jain-friendly" : `is ${dish.veg_type}, and the diet is ${who.diet}` });
  }
  return found;
}

export const untrackedAllergens = (allergens: string[]) => allergens.filter((a) => !TRACKED_ALLERGENS.includes(a));
