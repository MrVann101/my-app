import { describe, expect, it } from "vitest";
import { combineFoodEstimates, computeNutrients, computeRecipeNutrients, displayNutrient, getWeightWarning, nutrientRateSchema } from "@/lib/food";

describe("food nutrient scaling", () => {
  const rate = {
    caloriesPerG: 1.5,
    proteinPerG: 0.1,
    carbsPerG: 0.2,
    fatPerG: 0.05,
    fiberPerG: 0.03,
    sodiumPerG: 0.004,
    sugarPerG: 0.02,
  };

  it("computes every nutrient from weight and per-gram rates", () => {
    expect(computeNutrients(200, rate)).toEqual({
      calories: 300,
      proteinG: 20,
      carbsG: 40,
      fatG: 10,
      fiberG: 6,
      sodiumMg: 0.8,
      sugarG: 4,
    });
  });

  it("scales proportionally when weight changes", () => {
    const half = computeNutrients(100, rate);
    const full = computeNutrients(200, rate);
    expect(full.calories).toBe(half.calories * 2);
    expect(full.proteinG).toBe(half.proteinG * 2);
    expect(full.sodiumMg).toBe(half.sodiumMg * 2);
  });

  it("calculates recipe nutrition by servings without applying per-gram limits", () => {
    const perServing = {
      caloriesPerG: 420,
      proteinPerG: 32,
      carbsPerG: 48,
      fatPerG: 11,
      fiberPerG: 0,
      sodiumPerG: 0,
      sugarPerG: 0,
    };

    expect(computeRecipeNutrients(1, perServing)).toEqual({
      calories: 420,
      proteinG: 32,
      carbsG: 48,
      fatG: 11,
      fiberG: 0,
      sodiumMg: 0,
      sugarG: 0,
    });
    expect(computeRecipeNutrients(2, perServing).calories).toBe(840);
    expect(() => computeNutrients(1, perServing)).toThrow();
  });

  it("combines detected foods into one estimate while preserving total nutrients", () => {
    const combined = combineFoodEstimates([
      { foodName: "Rice", estimatedWeightG: 100, nutrientRate: rate, confidence: "high" },
      {
        foodName: "Beans",
        estimatedWeightG: 200,
        nutrientRate: { ...rate, caloriesPerG: 1, proteinPerG: 0.2 },
        confidence: "low",
      },
    ]);

    expect(combined).not.toBeNull();
    expect(combined?.foodName).toBe("Rice, Beans");
    expect(combined?.estimatedWeightG).toBe(300);
    expect(combined?.confidence).toBe("low");
    expect(computeNutrients(combined!.estimatedWeightG, combined!.nutrientRate)).toEqual({
      calories: 350,
      proteinG: 50,
      carbsG: 60,
      fatG: 15,
      fiberG: 9,
      sodiumMg: 1.2,
      sugarG: 6,
    });
  });

  it("returns no estimate when there are no detected foods", () => {
    expect(combineFoodEstimates([])).toBeNull();
  });

  it("rejects negative rates and impossible weights", () => {
    expect(() => nutrientRateSchema.parse({ ...rate, fatPerG: -1 })).toThrow();
    expect(() => computeNutrients(0, rate)).toThrow();
    expect(() => computeNutrients(100_001, rate)).toThrow();
  });

  it("returns soft warnings for implausible portion sizes", () => {
    expect(getWeightWarning(5)).toMatch(/small portion/);
    expect(getWeightWarning(2_001)).toMatch(/large portion/);
    expect(getWeightWarning(150)).toBeNull();
  });

  it("does not present unavailable zero nutrients as precise values", () => {
    expect(displayNutrient(0, "gemini", "g")).toBe("Not reported");
    expect(displayNutrient(0, "usda", "g")).toBe("0g");
    expect(displayNutrient(2.5, "manual", "mg")).toBe("2.5mg");
  });
});
