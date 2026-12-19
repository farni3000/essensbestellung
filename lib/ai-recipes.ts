import { getCategory } from "./categories";
import type { CategorySlug } from "./categories";
import { formatIngredients, formatServingsLabel } from "./ingredients";
import type { Ingredient, Recipe, RecipeInput } from "./types";
import { validateRecipeInput } from "./validation";

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const DEFAULT_MODEL = "deepseek-flash";
const REQUEST_TIMEOUT_MS = 90_000;
const MAX_AMOUNT = 10_000;
const MAX_INGREDIENTS = 100;

const MISSING_KEY_ERROR =
  "DEEPSEEK_API_KEY fehlt. Trag ihn in .env.local ein (siehe .env.example).";
const API_ERROR =
  "Die KI-Anfrage ist fehlgeschlagen. Versuch es gleich nochmal.";
const NETWORK_ERROR =
  "Die KI war nicht erreichbar. Prüf deine Internetverbindung und versuch es nochmal.";
const UNREADABLE_ERROR =
  "Die KI-Antwort war unlesbar. Versuch es nochmal.";
const INVALID_RECIPE_ERROR =
  "Die KI hat kein gültiges Rezept geliefert. Versuch es nochmal.";

export type GeneratedRecipeResult =
  | { ok: true; draft: RecipeInput }
  | { ok: false; error: string };

export type RecipePrompt = {
  system: string;
  user: string;
};

export type GenerateRecipeOptions = {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
};

const SYSTEM_PROMPT = `Du bist ein erfahrener Hobbykoch und erfindest neue, alltagstaugliche Rezepte für eine private Rezeptsammlung. Alle Ausgaben sind auf Deutsch.

Aufgabe:
- Erfinde genau EIN neues Rezept für die angegebene Kategorie und die angegebene Personenzahl.
- Die Zutatenmengen müssen genau für diese Personenzahl passen.
- Orientiere dich am bisherigen Geschmack der Sammlung. Rezepte aus derselben Kategorie haben eine hohe Relevanz und sind der wichtigste Maßstab (Küchenstil, Zutatenfamilien, Würzung, Sättigung, Aufwand). Rezepte aus anderen Kategorien sind nur leichter Kontext.
- Das neue Rezept soll frisch und interessant sein, aber zum bisherigen Geschmack passen. Kopiere kein bestehendes Rezept und variiere nicht nur minimal eines.
- Verwende gängige Zutaten, die es im normalen Supermarkt gibt. Keine exotischen Spezialzutaten.
- Die Zubereitung ist kurz, klar und in 3 bis 6 knappen Schritten formuliert (Imperativ, z. B. "Zwiebeln würfeln."). Keine Einleitung, keine Geschichte.

Antworte ausschließlich mit einem JSON-Objekt in genau dieser Form (keine Markdown-Zäune, kein weiterer Text):
{
  "name": "Rezeptname (max. 80 Zeichen)",
  "zubereitung": "Kurze, klare Zubereitung in 3 bis 6 Schritten, durch Zeilenumbrüche getrennt",
  "zutaten": [
    { "menge": 400, "einheit": "g", "name": "Spaghetti" }
  ]
}

Regeln für Zutaten:
- "menge" ist eine positive Zahl (kein Text, keine Brüche) oder null, wenn es keine sinnvolle Menge gibt (z. B. Salz, etwas Petersilie).
- "einheit" ist eine dieser Einheiten oder leer: g, kg, ml, l, EL, TL, Prise, Stück, Dose, Becher, Packung, Päckchen, Glas, Tube, Bund, Zehe, Stange.
- "name" ist der reine Zutatenname ohne Menge und Einheit (z. B. "Spaghetti", "Zwiebel", "Sahne").
- Gib 4 bis 15 Zutaten an.`;

function formatRecipeLine(
  recipe: Recipe,
  relevance: "hoch" | "niedrig",
): string {
  const categories = recipe.categories
    .map((slug) => getCategory(slug)?.label ?? slug)
    .join(", ");
  const ingredients = formatIngredients(
    recipe.ingredients,
    recipe.servings,
    recipe.servings,
  ).join("; ");

  return `- ${recipe.name} (Kategorien: ${categories}; Basis: ${formatServingsLabel(recipe.servings)}; Relevanz: ${relevance})\n  Zutaten: ${ingredients}`;
}

export function buildRecipePrompt(
  category: CategorySlug,
  recipes: Recipe[],
): RecipePrompt {
  const target = getCategory(category);
  if (!target) throw new Error(`Unbekannte Kategorie: ${category}`);

  const servings = target.defaultServings;
  const sameCategory = recipes.filter((recipe) =>
    recipe.categories.includes(category),
  );
  const otherCategories = recipes.filter(
    (recipe) => !recipe.categories.includes(category),
  );

  const sections: string[] = [
    `Kategorie: ${target.label}\nAnzahl Personen: ${servings}\nAufgabe: Erfinde genau ein neues Rezept für ${formatServingsLabel(servings)} in der Kategorie „${target.label}“. Alle Mengen müssen für genau ${formatServingsLabel(servings)} passen.`,
  ];

  if (sameCategory.length > 0) {
    sections.push(
      `Bisherige Rezepte mit HOHER Relevanz (gleiche Kategorie „${target.label}“ – wichtigster Geschmacksmaßstab):\n${sameCategory
        .map((recipe) => formatRecipeLine(recipe, "hoch"))
        .join("\n")}`,
    );
  } else {
    sections.push(
      `Es gibt noch keine bisherigen Rezepte in der Kategorie „${target.label}“.`,
    );
  }

  if (otherCategories.length > 0) {
    sections.push(
      `Weitere bisherige Rezepte mit NIEDRIGER Relevanz (andere Kategorien – nur als zusätzlicher Geschmackskontext):\n${otherCategories
        .map((recipe) => formatRecipeLine(recipe, "niedrig"))
        .join("\n")}`,
    );
  }

  sections.push(
    `Gewichtung: Richte dich in erster Linie nach den Rezepten mit hoher Relevanz. Rezepte mit niedriger Relevanz dürfen den Stil nur ergänzen und nicht dominieren. Wenn keine bisherigen Rezepte vorhanden sind, wähle ein übliches, beliebtes Gericht, das zur Kategorie passt.`,
  );

  return { system: SYSTEM_PROMPT, user: sections.join("\n\n") };
}

const UNIT_ALIASES: Record<string, string> = {
  g: "g",
  gramm: "g",
  kg: "kg",
  kilogramm: "kg",
  ml: "ml",
  milliliter: "ml",
  l: "l",
  liter: "l",
  el: "EL",
  esslöffel: "EL",
  tl: "TL",
  teelöffel: "TL",
  prise: "Prise",
  prisen: "Prise",
  stück: "Stück",
  stueck: "Stück",
  stücke: "Stück",
  dose: "Dose",
  dosen: "Dose",
  becher: "Becher",
  packung: "Packung",
  packungen: "Packung",
  päckchen: "Päckchen",
  paeckchen: "Päckchen",
  glas: "Glas",
  gläser: "Glas",
  glaeser: "Glas",
  tube: "Tube",
  tuben: "Tube",
  bund: "Bund",
  bünde: "Bund",
  buende: "Bund",
  zehe: "Zehe",
  zehen: "Zehe",
  stange: "Stange",
  stangen: "Stange",
  scheibe: "Scheibe",
  scheiben: "Scheibe",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeGeneratedUnit(value: unknown): string {
  const trimmed = asTrimmedString(value);
  if (!trimmed) return "";
  return UNIT_ALIASES[trimmed.toLowerCase()] ?? trimmed.slice(0, 30);
}

function parseGeneratedAmount(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 && value <= MAX_AMOUNT
      ? value
      : null;
  }
  if (typeof value !== "string") return null;

  const trimmed = value.trim().replace(",", ".");
  if (!trimmed) return null;

  const match = /^(\d+(?:\.\d+)?)\s*([A-Za-zÄÖÜäöüß]+)?$/.exec(trimmed);
  if (!match) return null;

  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_AMOUNT) {
    return null;
  }
  return parsed;
}

function parseGeneratedIngredient(raw: unknown): Ingredient | null {
  const data = asRecord(raw);
  if (!data) return null;

  const name = asTrimmedString(data.name ?? data.zutat);
  if (!name) return null;

  const rawAmount = data.menge ?? data.amount;
  let unit = normalizeGeneratedUnit(data.einheit ?? data.unit);

  // Handle strings like "400 g" that put the unit into the amount field.
  if (typeof rawAmount === "string" && !unit) {
    const match = /^\s*(\d+(?:[.,]\d+)?)\s+([A-Za-zÄÖÜäöüß]+)\s*$/.exec(
      rawAmount,
    );
    if (match && UNIT_ALIASES[match[2].toLowerCase()]) {
      unit = normalizeGeneratedUnit(match[2]);
    }
  }

  return {
    amount: parseGeneratedAmount(rawAmount),
    unit,
    name: name.slice(0, 200),
  };
}

function extractJsonObject(content: string): unknown | null {
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(text);
  } catch {
    // Fall through: the model may wrap the JSON in extra prose.
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function parseGeneratedRecipe(
  rawContent: string,
  category: CategorySlug,
): GeneratedRecipeResult {
  const target = getCategory(category);
  if (!target) return { ok: false, error: INVALID_RECIPE_ERROR };

  const parsed = asRecord(extractJsonObject(rawContent));
  if (!parsed) return { ok: false, error: UNREADABLE_ERROR };

  const name = asTrimmedString(parsed.name).slice(0, 120);
  if (!name) return { ok: false, error: INVALID_RECIPE_ERROR };

  const notes = asTrimmedString(
    parsed.zubereitung ?? parsed.description ?? parsed.notes,
  ).slice(0, 5000);
  if (!notes) return { ok: false, error: INVALID_RECIPE_ERROR };

  const rawIngredients = Array.isArray(parsed.zutaten)
    ? parsed.zutaten
    : Array.isArray(parsed.ingredients)
      ? parsed.ingredients
      : [];
  const ingredients: Ingredient[] = [];
  for (const entry of rawIngredients) {
    if (ingredients.length >= MAX_INGREDIENTS) break;
    const ingredient = parseGeneratedIngredient(entry);
    if (ingredient) ingredients.push(ingredient);
  }
  if (ingredients.length === 0) {
    return { ok: false, error: INVALID_RECIPE_ERROR };
  }

  const validation = validateRecipeInput({
    name,
    link: "",
    notes,
    categories: [category],
    servings: target.defaultServings,
    ingredients,
  });
  if (!validation.ok) return { ok: false, error: INVALID_RECIPE_ERROR };

  return { ok: true, draft: validation.value };
}

export async function generateRecipeDraft(
  category: CategorySlug,
  recipes: Recipe[],
  options: GenerateRecipeOptions = {},
): Promise<GeneratedRecipeResult> {
  const env = options.env ?? process.env;
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) return { ok: false, error: MISSING_KEY_ERROR };

  const baseUrl = (env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const model = env.DEEPSEEK_MODEL?.trim() || DEFAULT_MODEL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const prompt = buildRecipePrompt(category, recipes);

  let payload: unknown;
  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        response_format: { type: "json_object" },
        stream: false,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error("DeepSeek error:", response.status, body.slice(0, 500));
      return { ok: false, error: API_ERROR };
    }

    payload = await response.json();
  } catch (error) {
    console.error("DeepSeek request failed:", error);
    return { ok: false, error: NETWORK_ERROR };
  }

  const data = payload as {
    choices?: { message?: { content?: unknown } }[];
  };
  const rawContent = data.choices?.[0]?.message?.content;
  if (typeof rawContent !== "string" || !rawContent.trim()) {
    console.error("DeepSeek returned no recipe content");
    return { ok: false, error: UNREADABLE_ERROR };
  }

  const result = parseGeneratedRecipe(rawContent, category);
  if (!result.ok) {
    console.error("DeepSeek recipe invalid:", rawContent.slice(0, 500));
  }
  return result;
}
