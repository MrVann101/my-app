import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearFoodSearchCache, searchFoods } from "@/lib/food-search";
import * as usdaLocal from "@/lib/usda-local";

const usdaResponse = {
  foods: [
    {
      fdcId: 1001,
      description: "Rice",
      foodNutrients: [
        { nutrientName: "Energy", value: 130 },
        { nutrientName: "Protein", value: 2.7 },
        { nutrientName: "Carbohydrate, by difference", value: 28 },
        { nutrientName: "Total lipid (fat)", value: 0.3 },
      ],
    },
  ],
};

const offResponse = {
  products: [
    {
      code: "123",
      product_name: "Fallback snack",
      nutriments: {
        "energy-kcal_100g": 200,
        proteins_100g: 5,
        carbohydrates_100g: 20,
        fat_100g: 8,
      },
    },
  ],
};

function makeMockSupabase(rpcImpl: ReturnType<typeof vi.fn>): SupabaseClient {
  return { rpc: rpcImpl } as unknown as SupabaseClient;
}

describe("food provider search", () => {
  beforeEach(() => {
    process.env.USDA_API_KEY = "DEMO_KEY";
    clearFoodSearchCache();
    vi.restoreAllMocks();
  });

  it("returns no results for an empty query", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await searchFoods("   ")).toEqual({ results: [], providerUsed: "none" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("uses Supabase primary catalog first without calling external APIs when >= 3 matches exist", async () => {
    const rpcSpy = vi.fn().mockResolvedValue({
      error: null,
      data: [1, 2, 3].map((idx) => ({
        fdc_id: idx,
        food_name: `Supabase Chicken ${idx}`,
        data_type: "foundation_food",
        default_weight_g: 100,
        calories_per_g: 1.65,
        protein_per_g: 0.31,
        carbs_per_g: 0,
        fat_per_g: 0.036,
        fiber_per_g: 0,
        sodium_per_g: 0.74,
        sugar_per_g: 0,
      })),
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await searchFoods("supabase chicken test", {
      supabase: makeMockSupabase(rpcSpy),
    });

    expect(rpcSpy).toHaveBeenCalledWith("search_usda_foods", {
      p_query: "supabase chicken test",
      p_limit: 8,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.providerUsed).toBe("usda");
    expect(result.sourceTier).toBe("supabase");
    expect(result.results).toHaveLength(3);
  });

  it("falls back to bundled local USDA dataset without external fetch when Supabase is unmigrated", async () => {
    const rpcSpy = vi.fn().mockResolvedValue({
      error: { code: "PGRST205", message: "Could not find the function public.search_usda_foods" },
      data: null,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await searchFoods("chicken breast", {
      supabase: makeMockSupabase(rpcSpy),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.providerUsed).toBe("usda");
    expect(result.sourceTier).toBe("local");
    expect(result.results.length).toBeGreaterThanOrEqual(3);
    expect(result.results[0].dataSource).toBe("usda");
  });

  it("uses live USDA API backup for branded or unmatched queries", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(usdaResponse), { status: 200 }));

    const result = await searchFoods("brandx special crunch bar");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.providerUsed).toBe("usda");
    expect(result.sourceTier).toBe("api");
    expect(result.results[0].nutrientRate.caloriesPerG).toBe(1.3);
  });

  it("falls back to Open Food Facts when live USDA fails on unmatched query", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("upstream failure", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(offResponse), { status: 200 }));

    const result = await searchFoods("zzsnack brandx");
    expect(result.providerUsed).toBe("off");
    expect(result.sourceTier).toBe("api");
    expect(result.results[0].foodName).toBe("Fallback snack");
    const offUrl = new URL(String(vi.mocked(globalThis.fetch).mock.calls[1][0]));
    expect(offUrl.pathname).toBe("/api/v2/search");
    expect(offUrl.searchParams.get("fields")).toBe("code,product_name,brands,nutriments");
  });

  it("skips malformed rows via safeParse instead of crashing the whole API response", async () => {
    const mixedUsda = {
      foods: [
        {
          fdcId: 9991,
          description: "BROKEN HIGH CAL ITEM",
          foodNutrients: [{ nutrientName: "Energy", unitName: "kcal", value: 999999 }],
        },
        {
          fdcId: 9992,
          description: "VALID ATWATER ITEM",
          foodNutrients: [
            { nutrientName: "Energy (Atwater General Factors)", unitName: "kcal", value: 210 },
            { nutrientName: "Protein", unitName: "G", value: 12 },
            { nutrientName: "Total Sugars", unitName: "G", value: 4.5 },
          ],
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(mixedUsda), { status: 200 }),
    );

    const result = await searchFoods("zzmalformed mixed query");
    expect(result.providerUsed).toBe("usda");
    expect(result.results).toHaveLength(1);
    expect(result.results[0].foodName).toBe("Valid atwater item");
    expect(result.results[0].nutrientRate.caloriesPerG).toBe(2.1);
    expect(result.results[0].nutrientRate.sugarPerG).toBe(0.045);
  });

  it("returns partial verified dataset matches if external backup APIs fail", async () => {
    vi.spyOn(usdaLocal, "searchLocalUsdaFoods").mockReturnValueOnce([
      {
        providerId: "777",
        foodName: "Partial dataset item",
        brandName: null,
        defaultWeightG: 100,
        nutrientRate: {
          caloriesPerG: 1.5,
          proteinPerG: 0.1,
          carbsPerG: 0.1,
          fatPerG: 0.05,
          fiberPerG: 0.02,
          sodiumPerG: 0.3,
          sugarPerG: 0.01,
        },
        dataSource: "usda",
      },
    ]);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider unavailable"));

    const result = await searchFoods("partial dataset test");
    expect(result.providerUsed).toBe("usda");
    expect(result.sourceTier).toBe("local");
    expect(result.results).toHaveLength(1);
    expect(result.results[0].foodName).toBe("Partial dataset item");
  });

  it("returns a clearly labeled local estimate when dataset and live APIs miss for a known food", async () => {
    vi.spyOn(usdaLocal, "searchLocalUsdaFoods").mockReturnValueOnce([]);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider unavailable"));

    const result = await searchFoods("garlic");

    expect(result.providerUsed).toBe("estimate");
    expect(result.sourceTier).toBe("estimate");
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      foodName: "garlic",
      defaultWeightG: 100,
      dataSource: "estimate",
      nutrientRate: { caloriesPerG: 1.49 },
    });
  });

  it("still reports provider failure for foods without dataset matches or a local estimate", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider unavailable"));

    await expect(searchFoods("dragon fruit outage")).rejects.toThrow(
      "Food search providers are temporarily unavailable.",
    );
  });

  it("explains USDA rate limits when no dataset or local estimate match is available", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("provider unavailable", { status: 503 }));

    await expect(searchFoods("dragon fruit rate limit")).rejects.toMatchObject({
      message: "Food search limits were reached. Try again later or configure a USDA API key.",
      retryable: true,
    });
  });

  it("caches repeated normalized queries briefly", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(usdaResponse), { status: 200 }));
    await searchFoods("  zzbrand cache test ");
    await searchFoods("zzbrand cache test");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not load bundled local USDA dataset when Supabase returns a healthy empty result", async () => {
    const rpcSpy = vi.fn().mockResolvedValue({ error: null, data: [] });
    const localSpy = vi.spyOn(usdaLocal, "searchLocalUsdaFoods");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(usdaResponse), { status: 200 }));

    const result = await searchFoods("brandx supabase healthy empty", {
      supabase: makeMockSupabase(rpcSpy),
    });

    expect(localSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.providerUsed).toBe("usda");
    expect(result.sourceTier).toBe("api");
  });

  it("does not cache degraded estimate fallbacks when external APIs recover", async () => {
    vi.spyOn(usdaLocal, "searchLocalUsdaFoods").mockReturnValue([]);
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce(new Response(JSON.stringify(usdaResponse), { status: 200 }));

    const degradedResult = await searchFoods("garlic");
    expect(degradedResult.providerUsed).toBe("estimate");
    expect(degradedResult.degraded).toBe(true);

    const recoveredResult = await searchFoods("garlic");
    expect(recoveredResult.providerUsed).toBe("usda");
    expect(recoveredResult.sourceTier).toBe("api");
    expect(recoveredResult.degraded).toBeUndefined();
  });

  it("prioritizes unbranded general foods and caps to top 8 items", async () => {
    const multipleFoods = {
      foods: Array.from({ length: 15 }, (_, i) => ({
        fdcId: i + 1,
        description: i === 5 ? "ZZUNBRANDED SPECIAL" : `BRANDED SNACK ${i}`,
        brandName: i === 5 ? null : `Brand ${i}`,
        foodNutrients: [
          { nutrientName: "Energy", value: 100 },
          { nutrientName: "Protein", value: 2 },
          { nutrientName: "Carbohydrate, by difference", value: 20 },
          { nutrientName: "Total lipid (fat)", value: 1 },
        ],
      })),
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(multipleFoods), { status: 200 }),
    );
    const result = await searchFoods("zzunbranded special");
    expect(result.results.length).toBeLessThanOrEqual(8);
    expect(result.results[0].brandName).toBeNull();
    expect(result.results[0].foodName).toBe("Zzunbranded special");
  });
});
