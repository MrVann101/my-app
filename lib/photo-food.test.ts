import { describe, expect, it } from "vitest";
import {
  adjustPhotoItemWeight,
  buildPhotoFoodLogEntries,
  computePhotoMealSummary,
  createManualPhotoItem,
  getPhotoItemsValidationError,
  resetPhotoItemWeight,
  toEditablePhotoItems,
  updateManualPhotoItemCalories,
  updatePhotoItemFoodName,
  updatePhotoItemWeight,
} from "@/lib/photo-food";
import { foodLogRequestSchema } from "@/lib/food-log-schemas";
import type { AiPhotoEstimate } from "@/lib/types";

const sampleChickenEstimate: AiPhotoEstimate = {
  foodName: "Chicken Adobo",
  estimatedWeightG: 180.4,
  nutrientRate: {
    caloriesPerG: 2.1,
    proteinPerG: 0.22,
    carbsPerG: 0.04,
    fatPerG: 0.12,
    fiberPerG: 0.005,
    sodiumPerG: 4.5,
    sugarPerG: 0.02,
  },
  confidence: "high",
};

const sampleRiceEstimate: AiPhotoEstimate = {
  foodName: "Steamed White Rice",
  estimatedWeightG: 149.6,
  nutrientRate: {
    caloriesPerG: 1.3,
    proteinPerG: 0.027,
    carbsPerG: 0.28,
    fatPerG: 0.003,
    fiberPerG: 0.004,
    sodiumPerG: 0.01,
    sugarPerG: 0.001,
  },
  confidence: "medium",
};

describe("photo food weight-based editing", () => {
  it("normalizes AI estimates to whole grams, records initialWeightG, and computes initial calories", () => {
    const items = toEditablePhotoItems([sampleChickenEstimate, sampleRiceEstimate]);

    expect(items).toHaveLength(2);
    expect(items[0].estimatedWeightG).toBe(180);
    expect(items[0].initialWeightG).toBe(180);
    expect(items[0].weightText).toBe("180");
    expect(items[0].caloriesText).toBe("378"); // 180 * 2.1 = 378
    expect(items[0].isManual).toBe(false);

    expect(items[1].estimatedWeightG).toBe(150);
    expect(items[1].initialWeightG).toBe(150);
    expect(items[1].weightText).toBe("150");
    expect(items[1].caloriesText).toBe("195"); // 150 * 1.3 = 195
  });

  it("recalculates calories live on weight edit, steppers, and reset to AI estimate", () => {
    const [initial] = toEditablePhotoItems([sampleChickenEstimate]);

    const typed = updatePhotoItemWeight(initial, "250");
    expect(typed.estimatedWeightG).toBe(250);
    expect(typed.weightText).toBe("250");
    expect(typed.caloriesText).toBe("525"); // 250 * 2.1 = 525
    expect(typed.nutrientRate).toEqual(sampleChickenEstimate.nutrientRate);

    const steppedDown = adjustPhotoItemWeight(typed, -50);
    expect(steppedDown.estimatedWeightG).toBe(200);
    expect(steppedDown.weightText).toBe("200");
    expect(steppedDown.caloriesText).toBe("420"); // 200 * 2.1 = 420

    const reset = resetPhotoItemWeight(steppedDown);
    expect(reset.estimatedWeightG).toBe(180);
    expect(reset.weightText).toBe("180");
    expect(reset.caloriesText).toBe("378");

    const clampedMin = adjustPhotoItemWeight(reset, -500);
    expect(clampedMin.estimatedWeightG).toBe(1);
    expect(clampedMin.weightText).toBe("1");
  });

  it("preserves last valid weight during temporary empty input while blocking save validation", () => {
    const [initial] = toEditablePhotoItems([sampleChickenEstimate]);
    const cleared = updatePhotoItemWeight(initial, "");

    expect(cleared.weightText).toBe("");
    expect(cleared.estimatedWeightG).toBe(180);
    expect(() => computePhotoMealSummary([cleared])).not.toThrow();
    expect(getPhotoItemsValidationError([cleared])).toBe(
      "Enter a valid portion weight between 1g and 100,000g for every item.",
    );
  });

  it("derives manual-item rate safely, flags implausible >10 kcal/g inputs, and clears flag when weight increases", () => {
    let manual = createManualPhotoItem();
    expect(manual.isManual).toBe(true);
    expect(manual.initialWeightG).toBeNull();
    expect(manual.estimatedWeightG).toBe(100);
    expect(manual.weightText).toBe("100");

    // Auto-estimates known food rate before custom calories are entered
    manual = updatePhotoItemFoodName(manual, "banana");
    expect(manual.nutrientRate.caloriesPerG).toBe(0.89);
    expect(manual.caloriesText).toBe("89");

    // Custom calorie entry derives rate from current weight and locks it for subsequent weight edits
    manual = updateManualPhotoItemCalories(manual, "150");
    expect(manual.nutrientRate.caloriesPerG).toBe(1.5);
    expect(manual.exceedsCalorieDensity).toBe(false);
    manual = updatePhotoItemWeight(manual, "200");
    expect(manual.caloriesText).toBe("300"); // 1.5 * 200

    // Entering 500 kcal on 20g (25 kcal/g > 10) never crashes render, flags exceedsCalorieDensity, and blocks save
    manual = updatePhotoItemWeight(manual, "20");
    manual = updateManualPhotoItemCalories(manual, "500");
    expect(manual.exceedsCalorieDensity).toBe(true);
    expect(() => computePhotoMealSummary([manual])).not.toThrow();
    expect(getPhotoItemsValidationError([manual])).toBe(
      "Calories are too high for the entered weight (max 10 kcal per gram). Increase the portion weight or lower calories.",
    );

    // Fixing the weight from 20g to 100g resolves the 500 kcal density error automatically (5 kcal/g)
    manual = updatePhotoItemWeight(manual, "100");
    expect(manual.exceedsCalorieDensity).toBe(false);
    expect(manual.nutrientRate.caloriesPerG).toBe(5);
    expect(manual.caloriesText).toBe("500");
    expect(getPhotoItemsValidationError([manual])).toBeNull();
  });

  it("computes meal total weight, calories, and macros and builds schema-valid log payloads", () => {
    const aiItems = toEditablePhotoItems([sampleChickenEstimate, sampleRiceEstimate]);
    let manual = createManualPhotoItem();
    manual = updatePhotoItemFoodName(manual, "Olive Oil");
    manual = updatePhotoItemWeight(manual, "15");
    manual = updateManualPhotoItemCalories(manual, "120"); // 8 kcal/g

    const allItems = [...aiItems, manual];
    const summary = computePhotoMealSummary(allItems);

    expect(summary.totalWeightG).toBe(345); // 180 + 150 + 15
    expect(summary.totalCalories).toBe(693); // 378 + 195 + 120
    expect(Math.round(summary.totalProteinG)).toBe(44); // 39.6 + 4.05 + 0

    const payloads = buildPhotoFoodLogEntries(allItems, {
      logDate: "2026-12-05",
      timezone: "Asia/Manila",
      mealType: "lunch",
      provider: "gemini",
    });

    const parsed = foodLogRequestSchema.parse(payloads);
    expect(parsed).toHaveLength(3);
    expect(payloads[0]).toMatchObject({
      foodName: "Chicken Adobo",
      weightG: 180,
      source: "ai_photo",
      dataSource: "gemini",
      aiConfidence: "high",
    });
    expect(payloads[2]).toMatchObject({
      foodName: "Olive Oil",
      weightG: 15,
      source: "manual",
      dataSource: null,
      aiConfidence: null,
    });
  });
});
