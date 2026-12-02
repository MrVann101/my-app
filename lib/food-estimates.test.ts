import { describe, expect, it } from "vitest";
import { getFoodEstimateCaloriesPerGram } from "@/lib/food-estimates";

describe("getFoodEstimateCaloriesPerGram", () => {
  it("returns estimates for known foods and their simple plurals", () => {
    expect(getFoodEstimateCaloriesPerGram("banana")).toBe(0.89);
    expect(getFoodEstimateCaloriesPerGram("  APPLES ")).toBe(0.52);
    expect(getFoodEstimateCaloriesPerGram("eggs")).toBe(1.55);
  });

  it("returns null for foods without a local estimate", () => {
    expect(getFoodEstimateCaloriesPerGram("dragon fruit")).toBeNull();
    expect(getFoodEstimateCaloriesPerGram("constructor")).toBeNull();
  });
});
