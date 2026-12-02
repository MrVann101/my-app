import { z } from "zod";
import { foodWeightSchema, nutrientRateSchema, recipeServingNutrientRateSchema } from "@/lib/food";

const foodLogFields = {
  logDate: z.iso.date(),
  mealType: z.enum(["breakfast", "lunch", "dinner", "snack"]),
  foodName: z.string().trim().min(1).max(200),
  weightG: foodWeightSchema,
  source: z.enum(["ai_photo", "ai_text", "database", "manual"]),
  dataSource: z.enum(["usda", "off", "gemini", "groq"]).nullable().default(null),
  aiConfidence: z.enum(["low", "medium", "high"]).nullable().default(null),
  photoUrl: z.string().url().nullable().optional(),
  timezone: z.string().min(1).max(100).optional(),
};

const foodLogEntrySchema = z.object({
  ...foodLogFields,
  nutrientRate: nutrientRateSchema,
  isRecipe: z.literal(false).default(false),
});

const recipeLogEntrySchema = z.object({
  ...foodLogFields,
  nutrientRate: recipeServingNutrientRateSchema,
  isRecipe: z.literal(true),
});

export const foodLogInputSchema = z.union([recipeLogEntrySchema, foodLogEntrySchema]);

export const foodLogBatchInputSchema = z.array(foodLogInputSchema).min(1).max(100);
export const foodLogRequestSchema = z.union([foodLogInputSchema, foodLogBatchInputSchema]);

export type FoodLogInput = z.infer<typeof foodLogInputSchema>;
export type FoodLogRequest = z.infer<typeof foodLogRequestSchema>;
