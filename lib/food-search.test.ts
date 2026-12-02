import { beforeEach, describe, expect, it, vi } from "vitest";
import { searchFoods } from "@/lib/food-search";

const usdaResponse = { foods: [{ fdcId: 1, description: "Rice", foodNutrients: [{ nutrientName: "Energy", value: 130 }, { nutrientName: "Protein", value: 2.7 }, { nutrientName: "Carbohydrate, by difference", value: 28 }, { nutrientName: "Total lipid (fat)", value: 0.3 }] }] };
const offResponse = { products: [{ code: "123", product_name: "Fallback snack", nutriments: { "energy-kcal_100g": 200, proteins_100g: 5, carbohydrates_100g: 20, fat_100g: 8 } }] };

describe("food provider search", () => {
  beforeEach(() => {
    process.env.USDA_API_KEY = "DEMO_KEY";
    vi.restoreAllMocks();
  });

  it("returns USDA results first", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(usdaResponse), { status: 200 }));
    const result = await searchFoods("rice");
    expect(result.providerUsed).toBe("usda");
    expect(result.results[0].nutrientRate.caloriesPerG).toBe(1.3);
  });

  it("falls back to Open Food Facts when USDA fails", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("upstream failure", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(offResponse), { status: 200 }));
    const result = await searchFoods("snack");
    expect(result.providerUsed).toBe("off");
    expect(result.results[0].foodName).toBe("Fallback snack");
    const offUrl = new URL(String(vi.mocked(globalThis.fetch).mock.calls[1][0]));
    expect(offUrl.pathname).toBe("/api/v2/search");
    expect(offUrl.searchParams.get("fields")).toBe("code,product_name,brands,nutriments");
  });

  it("returns no results for an empty query", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await searchFoods("   ")).toEqual({ results: [], providerUsed: "none" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns a clearly labeled local estimate when both providers fail for a known food", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider unavailable"));

    const result = await searchFoods("garlic");

    expect(result.providerUsed).toBe("estimate");
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      foodName: "garlic",
      defaultWeightG: 100,
      dataSource: "estimate",
      nutrientRate: { caloriesPerG: 1.49 },
    });
  });

  it("still reports provider failure for foods without a local estimate", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider unavailable"));

    await expect(searchFoods("dragon fruit outage")).rejects.toThrow(
      "Food search providers are temporarily unavailable.",
    );
  });

  it("explains USDA rate limits when no local estimate is available", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("provider unavailable", { status: 503 }));

    await expect(searchFoods("dragon fruit rate limit")).rejects.toMatchObject({
      message: "Food search limits were reached. Try again later or configure a USDA API key.",
      retryable: true,
    });
  });

  it("caches repeated normalized queries briefly", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(usdaResponse), { status: 200 }));
    await searchFoods("  rice cache ");
    await searchFoods("rice cache");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("prioritizes unbranded general foods and caps to top 8 items", async () => {
    const multipleFoods = {
      foods: Array.from({ length: 15 }, (_, i) => ({
        fdcId: i + 1,
        description: i === 5 ? "RICE" : `BRANDED SNACK ${i}`,
        brandName: i === 5 ? null : `Brand ${i}`,
        foodNutrients: [
          { nutrientName: "Energy", value: 100 },
          { nutrientName: "Protein", value: 2 },
          { nutrientName: "Carbohydrate, by difference", value: 20 },
          { nutrientName: "Total lipid (fat)", value: 1 },
        ],
      })),
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(multipleFoods), { status: 200 }));
    const result = await searchFoods("rice general priority");
    expect(result.results.length).toBeLessThanOrEqual(8);
    // Generic unbranded food should be prioritized first
    expect(result.results[0].brandName).toBeNull();
    expect(result.results[0].foodName).toBe("Rice");
  });
});
