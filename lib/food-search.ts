import type { SupabaseClient } from "@supabase/supabase-js";
import { getFoodEstimateCaloriesPerGram } from "@/lib/food-estimates";
import { FoodProviderError, searchOpenFoodFacts, searchUsda, type FoodSearchResult } from "@/lib/food-providers";
import { searchLocalUsdaFoods } from "@/lib/usda-local";
import { searchSupabaseUsdaFoods } from "@/lib/usda-supabase";

const cacheTtlMs = 5 * 60 * 1000;
const maxCacheEntries = 500;
const minDatasetMatchCount = 3;
const maxSearchResults = 8;

export type FoodSearchSourceTier = "supabase" | "local" | "api" | "estimate" | "none";
export type FoodSearchResponse = {
  results: FoodSearchResult[];
  providerUsed: "usda" | "off" | "estimate" | "none";
  sourceTier?: FoodSearchSourceTier;
  degraded?: boolean;
};

const searchCache = new Map<string, { expiresAt: number; value: FoodSearchResponse }>();

export class FoodSearchError extends Error {
  constructor(message: string, public readonly retryable = false) {
    super(message);
  }
}

export function clearFoodSearchCache() {
  searchCache.clear();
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

function mergeUniqueResults(primary: FoodSearchResult[], backup: FoodSearchResult[]): FoodSearchResult[] {
  const merged: FoodSearchResult[] = [];
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();

  for (const item of [...primary, ...backup]) {
    const idKey = `${item.dataSource}:${item.providerId}`;
    const labelKey = `${item.foodName.trim().toLowerCase()}::${(item.brandName ?? "").trim().toLowerCase()}`;
    if (seenIds.has(idKey) || seenLabels.has(labelKey)) continue;
    seenIds.add(idKey);
    seenLabels.add(labelKey);
    merged.push(item);
  }

  return merged;
}

export async function searchFoods(
  query: string,
  options?: { supabase?: SupabaseClient; signal?: AbortSignal },
): Promise<FoodSearchResponse> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return { results: [], providerUsed: "none" };

  const cacheKey = normalizedQuery.toLocaleLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  searchCache.delete(cacheKey);

  // Tier 1: Supabase Postgres USDA catalog (primary)
  let datasetResults: FoodSearchResult[] = [];
  let datasetTier: "supabase" | "local" | null = null;
  let supabaseAvailable = false;

  if (options?.supabase) {
    const sbResults = await searchSupabaseUsdaFoods(
      options.supabase,
      normalizedQuery,
      maxSearchResults,
      options.signal,
    );
    if (sbResults !== null) {
      supabaseAvailable = true;
      if (sbResults.length > 0) {
        datasetResults = sbResults.slice(0, maxSearchResults);
        datasetTier = "supabase";
      }
    }
  }

  if (datasetResults.length >= minDatasetMatchCount) {
    return cacheResult(cacheKey, {
      results: datasetResults,
      providerUsed: "usda",
      sourceTier: "supabase",
    });
  }

  // Tier 2: Bundled local USDA dataset only when Supabase is unavailable/unmigrated
  if (!supabaseAvailable) {
    const localResults = searchLocalUsdaFoods(normalizedQuery, maxSearchResults);
    if (localResults.length > 0) {
      datasetResults = localResults.slice(0, maxSearchResults);
      datasetTier = "local";
    }
  }

  if (datasetResults.length >= minDatasetMatchCount) {
    return cacheResult(cacheKey, {
      results: datasetResults,
      providerUsed: "usda",
      sourceTier: "local",
    });
  }

  // Tier 3: Live external APIs as backup when dataset matches are missing or sparse (< 3)
  const providerTimeoutMs = datasetResults.length > 0 ? 2_500 : 4_000;
  const providerOptions = { timeoutMs: providerTimeoutMs, signal: options?.signal };

  let usdaFailed = false;
  let usdaRateLimited = false;
  try {
    const usdaResults = await searchUsda(normalizedQuery, providerOptions);
    if (usdaResults.length > 0) {
      const merged = prioritizeGeneralFoods(
        mergeUniqueResults(datasetResults, usdaResults),
        normalizedQuery,
      ).slice(0, maxSearchResults);
      return cacheResult(cacheKey, {
        results: merged,
        providerUsed: "usda",
        sourceTier: datasetTier ?? "api",
      });
    }
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    usdaFailed = true;
    usdaRateLimited = isRateLimitError(error);
    // Live USDA failure or no results falls through to Open Food Facts.
  }

  try {
    const offResults = await searchOpenFoodFacts(normalizedQuery, providerOptions);
    const merged = prioritizeGeneralFoods(
      mergeUniqueResults(datasetResults, offResults),
      normalizedQuery,
    ).slice(0, maxSearchResults);

    if (merged.length > 0) {
      const response: FoodSearchResponse = {
        results: merged,
        providerUsed: datasetResults.length > 0 ? "usda" : "off",
        sourceTier: datasetTier ?? "api",
      };
      return cacheResult(cacheKey, response);
    }

    const emptyResponse: FoodSearchResponse = {
      results: [],
      providerUsed: "none",
      sourceTier: "none",
      ...(usdaFailed ? { degraded: true } : {}),
    };
    return usdaFailed ? emptyResponse : cacheResult(cacheKey, emptyResponse);
  } catch (error) {
    if (options?.signal?.aborted) throw error;

    // Keep partial verified USDA dataset matches if external backup APIs are down (do not cache degraded state).
    if (datasetResults.length > 0) {
      return {
        results: datasetResults,
        providerUsed: "usda",
        sourceTier: datasetTier ?? "local",
        degraded: true,
      };
    }

    // Tier 4: Final local kcal/g estimate safety net (not cached so API recovery takes effect immediately).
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
      return {
        results: [estimate],
        providerUsed: "estimate",
        sourceTier: "estimate",
        degraded: true,
      };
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
