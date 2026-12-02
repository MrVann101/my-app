import { describe, expect, it } from "vitest";
import { nutrientRateSchema } from "@/lib/food";
import { getLocalUsdaDatasetMeta, searchLocalUsdaFoods } from "@/lib/usda-local";

describe("local USDA dataset search", () => {
  it("loads the compiled 2026-10-29 core USDA dataset", () => {
    const meta = getLocalUsdaDatasetMeta();
    expect(meta.release).toBe("2026-10-29");
    expect(meta.count).toBeGreaterThanOrEqual(13_000);
  });

  it("finds realistic whole-food matches quickly with valid nutrient rates", () => {
    const start = performance.now();
    const chickenResults = searchLocalUsdaFoods("chicken breast", 8);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
    expect(chickenResults.length).toBeGreaterThanOrEqual(3);
    expect(chickenResults[0].dataSource).toBe("usda");
    expect(chickenResults[0].brandName).toBeNull();
    expect(chickenResults[0].defaultWeightG).toBe(100);

    for (const item of chickenResults) {
      expect(nutrientRateSchema.safeParse(item.nutrientRate).success).toBe(true);
      expect(item.foodName.toLowerCase()).toContain("chicken");
    }

    const bananaResults = searchLocalUsdaFoods("banana", 8);
    expect(bananaResults.length).toBeGreaterThanOrEqual(3);
    expect(bananaResults.some((item) => item.nutrientRate.caloriesPerG > 0.5 && item.nutrientRate.caloriesPerG < 1.2)).toBe(true);

    const riceResults = searchLocalUsdaFoods("white rice", 8);
    expect(riceResults.length).toBeGreaterThanOrEqual(3);

    const eggResults = searchLocalUsdaFoods("boiled eggs", 8);
    expect(eggResults.length).toBeGreaterThanOrEqual(1);
    expect(eggResults.some((item) => item.foodName.toLowerCase().includes("egg"))).toBe(true);

    const garlicResults = searchLocalUsdaFoods("garlic", 8);
    expect(garlicResults.length).toBeGreaterThanOrEqual(1);
  });

  it("returns empty array for queries shorter than 2 characters or unknown branded items", () => {
    expect(searchLocalUsdaFoods("a", 8)).toEqual([]);
    expect(searchLocalUsdaFoods("   ", 8)).toEqual([]);
    expect(searchLocalUsdaFoods("myprotein impact whey isolate xyz", 8)).toEqual([]);
  });
});
