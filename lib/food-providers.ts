import { getUsdaApiKey } from "@/lib/env";
import { nutrientRateSchema } from "@/lib/food";
import type { FoodDataSource, NutrientRate } from "@/lib/types";

export type FoodSearchResult = {
  providerId: string;
  foodName: string;
  brandName: string | null;
  defaultWeightG: number;
  nutrientRate: NutrientRate;
  dataSource: Exclude<FoodDataSource, null> | "estimate";
};

export type ProviderRequestOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
};

export class FoodProviderError extends Error {
  constructor(public readonly provider: "usda" | "off", message: string, public readonly retryable = false) {
    super(message);
  }
}

const defaultRequestTimeoutMs = 4_000;

export function formatFoodTitle(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (trimmed === trimmed.toUpperCase()) {
    return trimmed
      .toLowerCase()
      .split(", ")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(", ");
  }
  return trimmed;
}

export async function searchUsda(query: string, options?: ProviderRequestOptions): Promise<FoodSearchResult[]> {
  const usdaApiKey = getUsdaApiKey();
  const url = new URL("https://api.nal.usda.gov/fdc/v1/foods/search");
  url.searchParams.set("query", query);
  url.searchParams.set("pageSize", "15");
  url.searchParams.set("dataType", "Foundation,SR Legacy,Survey (FNDDS),Branded");

  const response = await fetchWithTimeout(url, { "X-Api-Key": usdaApiKey }, options);
  if (response.status === 429) throw new FoodProviderError("usda", "USDA rate limit reached.", true);
  if (!response.ok) throw new FoodProviderError("usda", `USDA request failed with status ${response.status}.`, response.status >= 500);

  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.foods)) throw new FoodProviderError("usda", "USDA returned an invalid response.");

  return payload.foods.flatMap((food) => normalizeUsdaFood(food));
}

export async function searchOpenFoodFacts(query: string, options?: ProviderRequestOptions): Promise<FoodSearchResult[]> {
  const url = new URL("https://world.openfoodfacts.org/api/v2/search");
  url.searchParams.set("search_terms", query);
  url.searchParams.set("page_size", "20");
  url.searchParams.set("fields", "code,product_name,brands,nutriments");

  const response = await fetchWithTimeout(url, {}, options);
  if (response.status === 429) throw new FoodProviderError("off", "Open Food Facts rate limit reached.", true);
  if (!response.ok) throw new FoodProviderError("off", `Open Food Facts request failed with status ${response.status}.`, response.status >= 500);

  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.products)) throw new FoodProviderError("off", "Open Food Facts returned an invalid response.");

  return payload.products.flatMap((product) => normalizeOffProduct(product));
}

function normalizeUsdaFood(food: unknown): FoodSearchResult[] {
  if (!isRecord(food) || typeof food.fdcId !== "number" || typeof food.description !== "string") return [];
  const nutrients = Array.isArray(food.foodNutrients) ? food.foodNutrients : [];

  const valueFor = (names: string[]) => {
    const nutrient = nutrients.find((item) => isRecord(item) && names.includes(String(item.nutrientName).toLowerCase()));
    return isRecord(nutrient) && typeof nutrient.value === "number" ? nutrient.value : 0;
  };

  const resolveUsdaEnergyKcal = () => {
    const kcalNames = [
      "energy",
      "energy (kcal)",
      "energy (atwater general factors)",
      "energy (atwater specific factors)",
    ];
    for (const targetName of kcalNames) {
      const match = nutrients.find((item) => {
        if (!isRecord(item)) return false;
        const name = String(item.nutrientName).toLowerCase();
        if (name !== targetName) return false;
        if (typeof item.unitName !== "string") return true;
        return item.unitName.toLowerCase() === "kcal";
      });
      if (isRecord(match) && typeof match.value === "number") return match.value;
    }

    const kjMatch = nutrients.find(
      (item) =>
        isRecord(item) &&
        String(item.nutrientName).toLowerCase() === "energy" &&
        typeof item.unitName === "string" &&
        item.unitName.toLowerCase() === "kj" &&
        typeof item.value === "number",
    );
    return isRecord(kjMatch) && typeof kjMatch.value === "number" ? kjMatch.value / 4.184 : 0;
  };

  const parsed = nutrientRateSchema.safeParse({
    caloriesPerG: resolveUsdaEnergyKcal() / 100,
    proteinPerG: valueFor(["protein"]) / 100,
    carbsPerG: valueFor(["carbohydrate, by difference", "carbohydrates"]) / 100,
    fatPerG: valueFor(["total lipid (fat)", "fat"]) / 100,
    fiberPerG: valueFor(["fiber, total dietary", "fiber"]) / 100,
    sodiumPerG: valueFor(["sodium, na"]) / 100,
    sugarPerG: valueFor(["sugars, total including nlea", "total sugars", "sugars, total", "sugars"]) / 100,
  });

  if (!parsed.success) return [];

  return [
    {
      providerId: String(food.fdcId),
      foodName: formatFoodTitle(food.description),
      brandName: typeof food.brandName === "string" ? food.brandName : null,
      defaultWeightG: 100,
      nutrientRate: parsed.data,
      dataSource: "usda",
    },
  ];
}

function normalizeOffProduct(product: unknown): FoodSearchResult[] {
  if (!isRecord(product) || typeof product.code !== "string" || typeof product.product_name !== "string") return [];
  const nutrients = isRecord(product.nutriments) ? product.nutriments : {};
  const valueFor = (key: string) => (typeof nutrients[key] === "number" ? nutrients[key] : 0);

  const parsed = nutrientRateSchema.safeParse({
    caloriesPerG: (valueFor("energy-kcal_100g") || valueFor("energy_100g") / 4.184) / 100,
    proteinPerG: valueFor("proteins_100g") / 100,
    carbsPerG: valueFor("carbohydrates_100g") / 100,
    fatPerG: valueFor("fat_100g") / 100,
    fiberPerG: valueFor("fiber_100g") / 100,
    sodiumPerG: valueFor("sodium_100g") / 1000,
    sugarPerG: valueFor("sugars_100g") / 100,
  });

  if (!parsed.success) return [];

  return [
    {
      providerId: product.code,
      foodName: product.product_name,
      brandName: typeof product.brands === "string" ? product.brands : null,
      defaultWeightG: 100,
      nutrientRate: parsed.data,
      dataSource: "off",
    },
  ];
}

async function fetchWithTimeout(
  url: URL,
  extraHeaders: Record<string, string> = {},
  options?: ProviderRequestOptions,
): Promise<Response> {
  const timeoutMs = options?.timeoutMs ?? defaultRequestTimeoutMs;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options?.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;

  try {
    return await fetch(url, {
      signal: combinedSignal,
      redirect: "error",
      headers: { "User-Agent": "Bitewise/0.1 food search", ...extraHeaders },
    });
  } catch (error) {
    if (options?.signal?.aborted) {
      throw error;
    }
    throw new FoodProviderError(url.hostname.includes("usda") ? "usda" : "off", "Food provider timed out or could not be reached.", true);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
