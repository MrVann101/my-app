import { computeNutrients } from "@/lib/food";
import { getFoodEstimateCaloriesPerGram } from "@/lib/food-estimates";
import type { FoodLogInput } from "@/lib/food-log-schemas";
import type { MealSlot } from "@/lib/meal-slot";
import type { AiPhotoEstimate, NutrientRate } from "@/lib/types";

export type EditablePhotoItem = AiPhotoEstimate & {
  id: string;
  initialWeightG: number | null;
  weightText: string;
  caloriesText: string;
  isManual: boolean;
  hasCustomCalories: boolean;
  exceedsCalorieDensity: boolean;
};

export type PhotoMealSummary = {
  totalWeightG: number;
  totalCalories: number;
  totalProteinG: number;
  totalCarbsG: number;
  totalFatG: number;
};

const EMPTY_NUTRIENT_RATE: NutrientRate = {
  caloriesPerG: 0,
  proteinPerG: 0,
  carbsPerG: 0,
  fatPerG: 0,
  fiberPerG: 0,
  sodiumPerG: 0,
  sugarPerG: 0,
};

function createPhotoItemId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizePhotoProvider(provider: string | null | undefined): "gemini" | "groq" | null {
  if (provider === "gemini" || provider === "groq") return provider;
  return null;
}

export function toEditablePhotoItems(items: AiPhotoEstimate[]): EditablePhotoItem[] {
  return items.map((item) => {
    const safeWeight = Math.min(100_000, Math.max(1, Math.round(item.estimatedWeightG)));
    const kcal = Math.round(computeNutrients(safeWeight, item.nutrientRate).calories);
    return {
      ...item,
      estimatedWeightG: safeWeight,
      initialWeightG: safeWeight,
      id: createPhotoItemId(),
      weightText: String(safeWeight),
      caloriesText: String(kcal),
      isManual: false,
      hasCustomCalories: false,
      exceedsCalorieDensity: false,
    };
  });
}

export function createManualPhotoItem(): EditablePhotoItem {
  return {
    id: createPhotoItemId(),
    foodName: "",
    estimatedWeightG: 100,
    initialWeightG: null,
    weightText: "100",
    caloriesText: "0",
    nutrientRate: { ...EMPTY_NUTRIENT_RATE },
    confidence: "low",
    isManual: true,
    hasCustomCalories: false,
    exceedsCalorieDensity: false,
  };
}

export function updatePhotoItemFoodName(item: EditablePhotoItem, foodName: string): EditablePhotoItem {
  if (!item.isManual || item.hasCustomCalories) {
    return { ...item, foodName };
  }

  const matchedCaloriesPerG = getFoodEstimateCaloriesPerGram(foodName);
  const nutrientRate: NutrientRate = {
    ...EMPTY_NUTRIENT_RATE,
    caloriesPerG: matchedCaloriesPerG ?? 0,
  };
  const kcal = Math.round(computeNutrients(item.estimatedWeightG, nutrientRate).calories);

  return {
    ...item,
    foodName,
    nutrientRate,
    caloriesText: String(kcal),
    exceedsCalorieDensity: false,
  };
}

function applyManualWeightUpdate(item: EditablePhotoItem, safeWeight: number, rawWeightText: string): EditablePhotoItem {
  if (item.isManual && item.exceedsCalorieDensity) {
    const parsedCalories = Number(item.caloriesText.trim());
    const safeCalories = Number.isFinite(parsedCalories) ? Math.max(0, parsedCalories) : 0;
    const rawPerG = safeCalories / safeWeight;
    const exceedsCalorieDensity = rawPerG > 10;
    const caloriesPerG = Math.min(10, rawPerG);
    const nutrientRate: NutrientRate = {
      ...item.nutrientRate,
      caloriesPerG,
    };
    return {
      ...item,
      weightText: rawWeightText,
      estimatedWeightG: safeWeight,
      nutrientRate,
      exceedsCalorieDensity,
      caloriesText: exceedsCalorieDensity
        ? item.caloriesText
        : String(Math.round(computeNutrients(safeWeight, nutrientRate).calories)),
    };
  }

  const kcal = Math.round(computeNutrients(safeWeight, item.nutrientRate).calories);
  return {
    ...item,
    weightText: rawWeightText,
    estimatedWeightG: safeWeight,
    caloriesText: String(kcal),
  };
}

export function updatePhotoItemWeight(item: EditablePhotoItem, rawWeightText: string): EditablePhotoItem {
  const trimmed = rawWeightText.trim();
  const parsed = Number(trimmed);

  if (trimmed !== "" && Number.isFinite(parsed) && parsed > 0) {
    const safeWeight = Math.min(100_000, parsed);
    return applyManualWeightUpdate(item, safeWeight, rawWeightText);
  }

  return {
    ...item,
    weightText: rawWeightText,
  };
}

export function adjustPhotoItemWeight(item: EditablePhotoItem, deltaG: number): EditablePhotoItem {
  const nextWeight = Math.min(100_000, Math.max(1, Math.round(item.estimatedWeightG + deltaG)));
  return applyManualWeightUpdate(item, nextWeight, String(nextWeight));
}

export function resetPhotoItemWeight(item: EditablePhotoItem): EditablePhotoItem {
  if (item.initialWeightG === null) return item;
  const kcal = Math.round(computeNutrients(item.initialWeightG, item.nutrientRate).calories);
  return {
    ...item,
    estimatedWeightG: item.initialWeightG,
    weightText: String(item.initialWeightG),
    caloriesText: String(kcal),
  };
}

export function updateManualPhotoItemCalories(item: EditablePhotoItem, rawCaloriesText: string): EditablePhotoItem {
  const trimmed = rawCaloriesText.trim();
  const parsed = trimmed === "" ? 0 : Number(trimmed);
  const safeTotal = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  const rawPerG = safeTotal / item.estimatedWeightG;
  const exceedsCalorieDensity = rawPerG > 10;
  const caloriesPerG = Math.min(10, rawPerG);

  return {
    ...item,
    hasCustomCalories: trimmed !== "",
    caloriesText: rawCaloriesText,
    exceedsCalorieDensity,
    nutrientRate: {
      ...item.nutrientRate,
      caloriesPerG,
    },
  };
}

export function isPhotoItemWeightValid(item: EditablePhotoItem): boolean {
  const trimmed = item.weightText.trim();
  if (!trimmed) return false;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100_000;
}

export function getPhotoItemsValidationError(items: EditablePhotoItem[]): string | null {
  if (items.some((item) => !item.foodName.trim())) {
    return "Add a food name before saving.";
  }
  if (items.some((item) => !isPhotoItemWeightValid(item))) {
    return "Enter a valid portion weight between 1g and 100,000g for every item.";
  }
  if (items.some((item) => item.exceedsCalorieDensity)) {
    return "Calories are too high for the entered weight (max 10 kcal per gram). Increase the portion weight or lower calories.";
  }
  return null;
}

export function computePhotoMealSummary(items: EditablePhotoItem[]): PhotoMealSummary {
  return items.reduce<PhotoMealSummary>(
    (summary, item) => {
      const totals = computeNutrients(item.estimatedWeightG, item.nutrientRate);
      return {
        totalWeightG: summary.totalWeightG + item.estimatedWeightG,
        totalCalories: summary.totalCalories + totals.calories,
        totalProteinG: summary.totalProteinG + totals.proteinG,
        totalCarbsG: summary.totalCarbsG + totals.carbsG,
        totalFatG: summary.totalFatG + totals.fatG,
      };
    },
    {
      totalWeightG: 0,
      totalCalories: 0,
      totalProteinG: 0,
      totalCarbsG: 0,
      totalFatG: 0,
    },
  );
}

export function buildPhotoFoodLogEntries(
  items: EditablePhotoItem[],
  context: {
    logDate: string;
    timezone: string;
    mealType: MealSlot;
    provider: string | null;
  },
): FoodLogInput[] {
  const normalizedProvider = normalizePhotoProvider(context.provider);
  return items.map((item) => ({
    logDate: context.logDate,
    timezone: context.timezone,
    mealType: context.mealType,
    foodName: item.foodName.trim(),
    weightG: item.estimatedWeightG,
    nutrientRate: item.nutrientRate,
    source: item.isManual ? "manual" : "ai_photo",
    dataSource: item.isManual ? null : normalizedProvider,
    aiConfidence: item.isManual ? null : item.confidence,
    isRecipe: false,
  }));
}
