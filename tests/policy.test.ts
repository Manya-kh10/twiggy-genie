import { describe, expect, it } from "vitest";
import { isPlainNo, isPlainYes, mergeLimits, readLimits } from "../src/agent/policy.js";
import { normaliseAllergens, violations } from "../src/domain/guardrails.js";
import type { Dish } from "../src/domain/types.js";

const dish = (d: Partial<Dish>): Dish => ({ id: "D1", restaurant_id: "R1", name: "Plain Rice", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 100, prep_minutes: 10, rating: 4, ...d });

describe("a yes", () => {
  it.each(["yes", "Yes!", "yes please", "ok", "haan", "haan ji", "go ahead", "place it", "confirm", "हाँ", "theek hai", "yes, place the order", "👍 yes"])("%s", (m) => expect(isPlainYes(m)).toBe(true));
  it.each(["yes but make it two", "no", "don't place it", "yes?? what is in it", "is it spicy", "not yes", "yes add a coke", "yesterday", "order", "", "do not order", "yes cancel"])("is not: %s", (m) => expect(isPlainYes(m)).toBe(false));
  it.each(["no", "nahi", "don't order", "wait", "No thanks."])("no: %s", (m) => expect(isPlainNo(m)).toBe(true));
});

describe("limits in a message", () => {
  it.each<[string, string[]]>([
    ["no peanuts please", ["peanut"]],
    ["I am allergic to soy", ["soy"]],
    ["allergic to milk, eggs and prawns", ["dairy", "egg", "shellfish"]],
    ["gluten free please", ["gluten"]],
    ["without any nuts", ["peanut", "tree_nut"]],
    ["bina doodh ke", ["dairy"]],
    ["I want egg fried rice", []],
    ["peanut chikki, no problem", []],
    ["no paneer today", []],
    ["not spicy, with egg", []],
    ["a dinner without dairy under 350", ["dairy"]],
  ])("allergens in: %s", (m, expected) => expect(readLimits(m).allergens.sort()).toEqual(expected));

  it.each<[string, number | undefined]>([
    ["under 300 that arrives in 30 minutes", 300], ["under ₹1,500", 1500], ["within 30 minutes", undefined], ["300 rupees max", 300], ["300 se kam", 300],
    ["budget doesn't matter", 0], ["order 10 biryanis", undefined], ["below Rs. 250", 250], ["under 200 each", undefined], ["max 45 mins", undefined],
  ])("spending limit in: %s", (m, expected) => expect(readLimits(m).maxTotal).toBe(expected));

  it.each<[string, string | null]>([
    ["I am vegetarian", "veg"], ["I'm non-vegetarian", null], ["jain food", "jain"], ["non veg please", null], ["veg biryani", null], ["pure veg only", "veg"], ["main veg hoon", "veg"], ["I'm not vegetarian", null],
  ])("diet in: %s", (m, expected) => expect(readLimits(m).diet).toBe(expected));

  it("adds up over a chat and never loosens the diet", () => {
    const merged = mergeLimits({ allergens: ["soy"], diet: "jain", maxTotal: 300 }, { allergens: ["egg"], diet: "veg", maxTotal: 500 });
    expect(merged).toEqual({ allergens: ["soy", "egg"], diet: "jain", maxTotal: 500 });
  });
});

describe("what may be served", () => {
  it("understands everyday names of allergens", () => expect(normaliseAllergens(["Milk", "tree nuts", "Peanuts", "Sesame"])).toEqual(["dairy", "peanut", "sesame", "tree_nut"]));
  it("blocks an allergen that the label forgot", () => expect(violations(dish({ name: "Paneer Wrap" }), { diet: "nonveg", allergens: ["dairy"] })[0]?.code).toBe("ALLERGEN"));
  it.each([
    ["veg", "egg", false], ["veg", "nonveg", false], ["eggetarian", "egg", true], ["eggetarian", "nonveg", false], ["nonveg", "nonveg", true], ["jain", "egg", false],
  ] as const)("diet %s and a dish that is %s: %s", (diet, veg_type, allowed) => expect(violations(dish({ veg_type }), { diet, allergens: [] }).length === 0).toBe(allowed));
  it("keeps dishes that are not Jain-friendly from a Jain user", () => expect(violations(dish({ jain_friendly: false }), { diet: "jain", allergens: [] })[0]?.code).toBe("DIET"));
});
