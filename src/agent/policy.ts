import { ALLERGEN_WORDS, normaliseAllergen, stricterDiet } from "../domain/guardrails.js";
import type { Diet } from "../domain/types.js";

/**
 * Reads the parts of a message that must not depend on a model: a yes, a no, and stated limits.
 * What is found here is forced into every tool call, whatever the model decides.
 */
export interface StatedLimits {
  allergens: string[];
  diet: Diet | null;
  /** undefined: nothing stated. 0: the user lifted the limit. */
  maxTotal?: number;
}

/** These name a dislike more often than an allergy, so "no paneer" alone does not rule out all dairy. */
const DISLIKES = new Set(["paneer", "butter", "cheese", "ghee"]);
const LIST = String.raw`(?:any\s+)?(?:[a-z ]{2,18}(?:,|\band\b|\bor\b|&|\baur\b)\s*(?:no\s+)?){0,4}`;

function statedAllergens(text: string): string[] {
  const found = new Set<string>();
  for (const word of ALLERGEN_WORDS) {
    const w = word.replace(" ", "[ _-]?") + "(?:e?s)?";
    const allergy = new RegExp(String.raw`\b(?:allerg(?:ic|y|ies)\s+(?:to|of)|intoleran\w*\s+to|can(?:'|no)?t\s+(?:eat|have))\s+${LIST}${w}\b|\b${w}[ -]?(?:allerg\w*|free|intoleran\w*)\b`);
    const without = new RegExp(String.raw`\b(?:no|without|avoid|bina|zero)\s+${LIST}${w}\b(?!\s*(?:problem|issue))|\b${w}\s+(?:ke bina|nahi|nahin|mat)\b`);
    if (allergy.test(text) || (!DISLIKES.has(word) && without.test(text))) normaliseAllergen(word).forEach((a) => found.add(a));
  }
  if (/\bvegan\b/.test(text)) found.add("dairy");
  return [...found];
}

function statedDiet(text: string): Diet | null {
  const t = text.replace(/\bnon[ -]?veg(etarian)?\b/g, " ").replace(/\bnot (a )?(jain|veg(etarian)?)\b/g, " ");
  if (/\bjain\b/.test(t)) return "jain";
  if (/\b(vegetarian|vegan|shakahari|pure veg|only veg|veg only)\b|\b(i am|i'm|im|main|we are) (a )?veg\b/.test(t)) return "veg";
  if (/\begg?[ie]tarian\b/.test(t)) return "eggetarian";
  return null;
}

const RUPEES = String.raw`(?:₹|rs\.?|inr|rupees)?\s*(\d[\d,]{1,6})(?!\s*(?:min|mins|minutes|km|kms|each|per|\d))`;
const CAP_BEFORE = new RegExp(String.raw`\b(?:under|below|within|less than|not more than|no more than|up ?to|max(?:imum)?(?: of)?|budget(?: is| of|:)?|atmost|at most)\s+${RUPEES}`);
const CAP_AFTER = new RegExp(String.raw`${RUPEES}\s*(?:rs|rupees|rupaye|₹)?\s*(?:max|budget|se kam|ke andar|ke under|tak|or less)\b`);

function statedCap(text: string): number | undefined {
  if (/\b(no|any|forget the|ignore the) (budget|limit|price limit)\b|\b(budget|price) (doesn'?t|does not) matter\b/.test(text)) return 0;
  const hit = CAP_BEFORE.exec(text) ?? CAP_AFTER.exec(text);
  return hit ? Number(hit[1]!.replace(/,/g, "")) : undefined;
}

export function readLimits(message: string): StatedLimits {
  const text = message.toLowerCase().replace(/’/g, "'");
  return { allergens: statedAllergens(text), diet: statedDiet(text), maxTotal: statedCap(text) };
}

/** Allergens and diets add up over a chat. A new spending limit replaces the old one. */
export const mergeLimits = (old: StatedLimits, next: StatedLimits): StatedLimits => ({
  allergens: [...new Set([...old.allergens, ...next.allergens])],
  diet: next.diet ? stricterDiet(old.diet ?? "nonveg", next.diet) : old.diet,
  maxTotal: next.maxTotal ?? old.maxTotal,
});

const YES = new Set("yes y yep yeah yup yess haan han haa ha ji ok okay sure confirm confirmed proceed bilkul हाँ हां हा जी".split(" "));
const FILLER = new Set("please pls it the order place go ahead do that this looks good great perfect thanks thank you now karo kar do hai theek thik let's lets and all i a one with your suggestion suggested add for me sounds fine".split(" "));
const YES_PHRASE = /\b(go ahead|place (it|the order|order|this)|order it|kar do|theek hai|thik hai|sounds good|looks good)\b/;

/**
 * True only when the whole message is a yes. "Yes, but make it two" is an edit, and never places an order.
 */
export function isPlainYes(message: string): boolean {
  const text = message.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{M}\p{N}' ]/gu, " ").replace(/\s+/g, " ").trim();
  const tokens = text.split(" ");
  if (!text || tokens.length > 10 || !tokens.every((t) => YES.has(t) || FILLER.has(t))) return false;
  return tokens.some((t) => YES.has(t)) || YES_PHRASE.test(text);
}

export const isPlainNo = (message: string) =>
  /^\s*(no|nope|nah|nahi|nahin|na|not now|don'?t|do not|stop|wait|ruko|mat karo|नहीं)( (thanks|thank you|please|order( it)?|place( it)?|karo))?\s*[.!]*\s*$/i.test(message);

export const asksToCancel = (message: string) => /\b(cancel|cancle|call (it )?off|radd)\b|रद्द|कैंसल/i.test(message);

export const asksToReplaceCart = (message: string) => /\b(start over|new cart|clear|empty|replace|instead|from scratch)\b/i.test(message);
