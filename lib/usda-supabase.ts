import type { SupabaseClient } from "@supabase/supabase-js";
import { nutrientRateSchema } from "@/lib/food";
import type { FoodSearchResult } from "@/lib/food-providers";

const supabaseSearchTimeoutMs = 2_500;

type UsdaFoodRpcRow = {
  fdc_id: number;
  food_name: string;
  data_type?: string;
  default_weight_g: number | string;
  calories_per_g: number | string;
  protein_per_g: number | string;
  carbs_per_g: number | string;
  fat_per_g: number | string;
  fiber_per_g: number | string;
  sodium_per_g: number | string;
  sugar_per_g: number | string;
};

export async function searchSupabaseUsdaFoods(
  supabase: SupabaseClient,
  query: string,
  limit = 8,
  signal?: AbortSignal,
): Promise<FoodSearchResult[] | null> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const timeoutSignal = signal
    ? AbortSignal.any([AbortSignal.timeout(supabaseSearchTimeoutMs), signal])
    : AbortSignal.timeout(supabaseSearchTimeoutMs);

  try {
    const rpcCall = supabase.rpc("search_usda_foods", {
      p_query: trimmed,
      p_limit: limit,
    });
    const { data, error } =
      typeof (rpcCall as { abortSignal?: (s: AbortSignal) => typeof rpcCall }).abortSignal === "function"
        ? await (rpcCall as { abortSignal: (s: AbortSignal) => typeof rpcCall }).abortSignal(timeoutSignal)
        : await rpcCall;

    if (error || !Array.isArray(data)) {
      return null;
    }

    const results: FoodSearchResult[] = [];
    for (const row of data as UsdaFoodRpcRow[]) {
      if (typeof row?.fdc_id !== "number" || typeof row?.food_name !== "string") continue;

      const parsedRate = nutrientRateSchema.safeParse({
        caloriesPerG: Number(row.calories_per_g),
        proteinPerG: Number(row.protein_per_g),
        carbsPerG: Number(row.carbs_per_g),
        fatPerG: Number(row.fat_per_g),
        fiberPerG: Number(row.fiber_per_g),
        sodiumPerG: Number(row.sodium_per_g),
        sugarPerG: Number(row.sugar_per_g),
      });

      if (!parsedRate.success) continue;

      const defaultWeight = Number(row.default_weight_g);
      results.push({
        providerId: String(row.fdc_id),
        foodName: row.food_name,
        brandName: null,
        defaultWeightG: Number.isFinite(defaultWeight) && defaultWeight > 0 ? defaultWeight : 100,
        nutrientRate: parsedRate.data,
        dataSource: "usda",
      });
    }

    return results;
  } catch {
    return null;
  }
}
