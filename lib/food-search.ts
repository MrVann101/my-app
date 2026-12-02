import { FoodProviderError, searchOpenFoodFacts, searchUsda, type FoodSearchResult } from "@/lib/food-providers";
import { getFoodEstimateCaloriesPerGram } from "@/lib/food-estimates";

const cacheTtlMs = 5 * 60 * 1000;
const maxCacheEntries = 500;
type FoodSearchResponse = { results: FoodSearchResult[]; providerUsed: "usda" | "off" | "estimate" | "none" };
const searchCache = new Map<string, { expiresAt: number; value: FoodSearchResponse }>();

export class FoodSearchError extends Error {
  constructor(message: string, public readonly retryable = false) {
    super(message);
  }
}

export function prioritizeGeneralFoods(results: FoodSearchResult[], query: string): FoodSearchResult[] {
  const q = query.trim().toLowerCase();
  return [...results].sort((a, b) => {
    const aIsGeneric = !a.brandName;
    const bIsGeneric = !b.brandName;
    if (aIsGeneric && !bIsGeneric) return -1;
    if (!aIsGeneric && bIsGeneric) return 1;

    const aExact = a.foodName.toLowerCase() === q;
    const bExact = b.foodName.toLowerCase() === q;
    if (aExact && !bExact) return -1;
    if (!aExact && bExact) return 1;

    const aStarts = a.foodName.toLowerCase().startsWith(q);
    const bStarts = b.foodName.toLowerCase().startsWith(q);
    if (aStarts && !bStarts) return -1;
    if (!aStarts && bStarts) return 1;

    return 0;
  });
}

export async function searchFoods(query: string): Promise<FoodSearchResponse> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return { results: [], providerUsed: "none" };
  const cacheKey = normalizedQuery.toLocaleLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  searchCache.delete(cacheKey);

  let usdaRateLimited = false;
  try {
    const usdaResults = await searchUsda(normalizedQuery);
    if (usdaResults.length > 0) {
      const filtered = prioritizeGeneralFoods(usdaResults, normalizedQuery).slice(0, 8);
      return cacheResult(cacheKey, { results: filtered, providerUsed: "usda" });
    }
  } catch (error) {
    usdaRateLimited = isRateLimitError(error);
    // USDA failure or no results falls through to Open Food Facts.
  }

  try {
    const offResults = await searchOpenFoodFacts(normalizedQuery);
    const filtered = prioritizeGeneralFoods(offResults, normalizedQuery).slice(0, 8);
    return cacheResult(cacheKey, { results: filtered, providerUsed: filtered.length > 0 ? "off" : "none" });
  } catch (error) {
    const caloriesPerG = getFoodEstimateCaloriesPerGram(normalizedQuery);
    if (caloriesPerG !== null) {
      const estimate: FoodSearchResult = {
        providerId: `estimate:${cacheKey}`,
        foodName: normalizedQuery,
        brandName: null,
        defaultWeightG: 100,
        nutrientRate: {
          caloriesPerG,
          proteinPerG: 0,
          carbsPerG: 0,
          fatPerG: 0,
          fiberPerG: 0,
          sodiumPerG: 0,
          sugarPerG: 0,
        },
        dataSource: "estimate",
      };
      return cacheResult(cacheKey, { results: [estimate], providerUsed: "estimate" });
    }
    const rateLimited = usdaRateLimited || isRateLimitError(error);
    throw new FoodSearchError(
      rateLimited
        ? "Food search limits were reached. Try again later or configure a USDA API key."
        : "Food search providers are temporarily unavailable.",
      rateLimited,
    );
  }
}

function isRateLimitError(error: unknown): boolean {
  return error instanceof FoodProviderError && error.message.toLowerCase().includes("rate limit");
}

function cacheResult(cacheKey: string, value: FoodSearchResponse) {
  const now = Date.now();
  if (searchCache.size >= maxCacheEntries) {
    for (const [key, entry] of searchCache.entries()) {
      if (entry.expiresAt <= now) searchCache.delete(key);
    }
    if (searchCache.size >= maxCacheEntries) {
      const oldestKey = searchCache.keys().next().value;
      if (oldestKey) searchCache.delete(oldestKey);
    }
  }
  searchCache.set(cacheKey, { expiresAt: now + cacheTtlMs, value });
  return value;
}
