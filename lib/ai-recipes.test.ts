import { describe, expect, it, vi } from "vitest";
import {
  buildRecipePrompt,
  generateRecipeDraft,
  parseGeneratedRecipe,
} from "./ai-recipes";
import type { Recipe } from "./types";

function makeRecipe(overrides: Partial<Recipe> & Pick<Recipe, "name">): Recipe {
  return {
    id: overrides.name.toLowerCase().replace(/\s+/g, "-"),
    link: "",
    notes: "",
    categories: ["normal"],
    servings: 4,
    ingredients: [],
    lastCookedAt: null,
    cookCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const recipes: Recipe[] = [
  makeRecipe({
    name: "Tomatenpasta",
    categories: ["normal"],
    servings: 4,
    ingredients: [
      { amount: 500, unit: "g", name: "Spaghetti" },
      { amount: 400, unit: "g", name: "Tomaten" },
    ],
  }),
  makeRecipe({
    name: "Omelett",
    categories: ["alleine"],
    servings: 1,
    ingredients: [{ amount: 3, unit: "", name: "Eier" }],
  }),
  makeRecipe({
    name: "Toast",
    categories: ["normal", "alleine"],
    servings: 4,
    ingredients: [{ amount: 4, unit: "Scheibe", name: "Brot" }],
  }),
];

function successResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

const validContent = JSON.stringify({
  name: "Cremige Paprikapasta",
  zubereitung: "Nudeln kochen.\nPaprika anbraten.\nAlles vermengen.",
  zutaten: [
    { menge: 400, einheit: "g", name: "Pasta" },
    { menge: "1,5", einheit: "zehen", name: "Knoblauch" },
    { menge: null, einheit: "", name: "Salz" },
  ],
});

describe("buildRecipePrompt", () => {
  it("puts recipes from the target category first with high relevance", () => {
    const { system, user } = buildRecipePrompt("normal", recipes);

    expect(system).toContain("JSON");
    expect(user).toContain("Anzahl Personen: 4");

    const highStart = user.indexOf("HOHER Relevanz");
    const lowStart = user.indexOf("NIEDRIGER Relevanz");
    expect(highStart).toBeGreaterThan(-1);
    expect(lowStart).toBeGreaterThan(highStart);

    const highSection = user.slice(highStart, lowStart);
    const lowSection = user.slice(lowStart);

    expect(highSection).toContain("Tomatenpasta");
    expect(highSection).toContain("Toast");
    expect(highSection).toContain("500 g Spaghetti");
    expect(highSection).not.toContain("Omelett");

    expect(lowSection).toContain("Omelett");
    expect(lowSection).not.toContain("Tomatenpasta");
  });

  it("uses the category's default servings", () => {
    expect(buildRecipePrompt("zu-dritt", recipes).user).toContain(
      "Anzahl Personen: 3",
    );
    const alleine = buildRecipePrompt("alleine", recipes).user;
    expect(alleine).toContain("Anzahl Personen: 1");
    expect(alleine).toContain("für genau 1 Person");
    expect(alleine).toContain("HOHER Relevanz");
    expect(alleine).toContain("Omelett");
    expect(alleine).toContain("Toast");
  });

  it("handles an empty collection and a category without own recipes", () => {
    const empty = buildRecipePrompt("zu-dritt", []).user;
    expect(empty).toContain("Anzahl Personen: 3");
    expect(empty).toContain("noch keine bisherigen Rezepte");
    expect(empty).not.toContain("HOHER Relevanz");
    expect(empty).not.toContain("NIEDRIGER Relevanz");

    const noOwn = buildRecipePrompt("zu-dritt", recipes).user;
    expect(noOwn).toContain("noch keine bisherigen Rezepte in der Kategorie");
    expect(noOwn).toContain("NIEDRIGER Relevanz");
    expect(noOwn).not.toContain("HOHER Relevanz");
  });
});

describe("parseGeneratedRecipe", () => {
  it("builds a validated draft for the target category", () => {
    const result = parseGeneratedRecipe(validContent, "zu-dritt");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.draft.name).toBe("Cremige Paprikapasta");
    expect(result.draft.notes).toBe(
      "Nudeln kochen.\nPaprika anbraten.\nAlles vermengen.",
    );
    expect(result.draft.categories).toEqual(["zu-dritt"]);
    expect(result.draft.servings).toBe(3);
    expect(result.draft.link).toBe("");
    expect(result.draft.ingredients).toEqual([
      { amount: 400, unit: "g", name: "Pasta" },
      { amount: 1.5, unit: "Zehe", name: "Knoblauch" },
      { amount: null, unit: "", name: "Salz" },
    ]);
  });

  it("accepts markdown fences, prose and English keys", () => {
    const content = `Hier ist das Rezept:\n\`\`\`json\n${JSON.stringify({
      name: "Ofengemüse",
      description: "Gemüse schneiden.\nBacken.",
      ingredients: [
        { amount: "2", unit: "Stange", name: "Möhren" },
        { amount: "400 g", unit: "", name: "Kartoffeln" },
        { amount: "etwas", unit: "Prise", name: "Salz" },
      ],
    })}\n\`\`\``;

    const result = parseGeneratedRecipe(content, "alleine");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.draft.servings).toBe(1);
    expect(result.draft.ingredients).toEqual([
      { amount: 2, unit: "Stange", name: "Möhren" },
      { amount: 400, unit: "g", name: "Kartoffeln" },
      { amount: null, unit: "Prise", name: "Salz" },
    ]);
  });

  it("rejects unreadable or incomplete answers", () => {
    expect(parseGeneratedRecipe("kein json", "normal").ok).toBe(false);
    expect(
      parseGeneratedRecipe(
        JSON.stringify({ name: "", zubereitung: "x", zutaten: [] }),
        "normal",
      ).ok,
    ).toBe(false);
    expect(
      parseGeneratedRecipe(
        JSON.stringify({
          name: "Test",
          zubereitung: "x",
          zutaten: [{ menge: 1, einheit: "g", name: "" }],
        }),
        "normal",
      ).ok,
    ).toBe(false);
    expect(
      parseGeneratedRecipe(
        JSON.stringify({ name: "Test", zubereitung: "", zutaten: [] }),
        "normal",
      ).ok,
    ).toBe(false);
  });
});

describe("generateRecipeDraft", () => {
  it("reports a missing API key without calling fetch", async () => {
    const fetchImpl = vi.fn();
    const result = await generateRecipeDraft("normal", recipes, {
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("DEEPSEEK_API_KEY");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("calls DeepSeek with the weighted prompt and returns the draft", async () => {
    const fetchImpl = vi.fn(async () => successResponse(validContent));

    const result = await generateRecipeDraft("normal", recipes, {
      env: { DEEPSEEK_API_KEY: "test-key" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.draft.categories).toEqual(["normal"]);
      expect(result.draft.servings).toBe(4);
    }

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-key",
    );

    const body = JSON.parse(String(init.body)) as {
      model: string;
      response_format: { type: string };
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe("deepseek-flash");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[1].content).toContain("HOHER Relevanz");
    expect(body.messages[1].content).toContain("Tomatenpasta");
  });

  it("honours DEEPSEEK_BASE_URL and DEEPSEEK_MODEL", async () => {
    const fetchImpl = vi.fn(async () => successResponse(validContent));

    await generateRecipeDraft("normal", recipes, {
      env: {
        DEEPSEEK_API_KEY: "test-key",
        DEEPSEEK_BASE_URL: "https://example.test/v1/",
        DEEPSEEK_MODEL: "deepseek-reasoner",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://example.test/v1/chat/completions");
    expect(JSON.parse(String(init.body)).model).toBe("deepseek-reasoner");
  });

  it("returns a friendly error for API and network failures", async () => {
    const apiError = vi.fn(
      async () => new Response("boom", { status: 500 }),
    );
    const failed = await generateRecipeDraft("normal", recipes, {
      env: { DEEPSEEK_API_KEY: "test-key" },
      fetchImpl: apiError as unknown as typeof fetch,
    });
    expect(failed.ok).toBe(false);

    const networkError = vi.fn(async () => {
      throw new Error("offline");
    });
    const offline = await generateRecipeDraft("normal", recipes, {
      env: { DEEPSEEK_API_KEY: "test-key" },
      fetchImpl: networkError as unknown as typeof fetch,
    });
    expect(offline.ok).toBe(false);
    if (!offline.ok) expect(offline.error).toContain("nicht erreichbar");
  });
});
