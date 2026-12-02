import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { FoodSearchResult } from "@/lib/food-providers";
import type { NutrientRate } from "@/lib/types";

type RawUsdaFoodRecord = {
  fdcId: number;
  foodName: string;
  dataType: "foundation_food" | "sr_legacy_food" | "survey_fndds_food";
  defaultWeightG: number;
  nutrientRate: NutrientRate;
};

type CompiledUsdaPayload = {
  release: string;
  count: number;
  foods: RawUsdaFoodRecord[];
};

type IndexedUsdaFood = {
  result: FoodSearchResult;
  dataTypePriority: number;
  lowerName: string;
  headName: string;
  headTokens: string[];
  tokens: string[];
};

type LocalUsdaIndex = {
  release: string;
  count: number;
  items: IndexedUsdaFood[];
};

const DATA_TYPE_PRIORITY: Record<RawUsdaFoodRecord["dataType"], number> = {
  foundation_food: 0,
  sr_legacy_food: 1,
  survey_fndds_food: 2,
};

let cachedIndex: LocalUsdaIndex | null = null;

function resolveDatasetPath(): string {
  const candidates = [
    path.join(process.cwd(), "data", "usda-foods.json.gz"),
    path.join(process.cwd(), "my-app", "data", "usda-foods.json.gz"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Compiled USDA dataset not found. Checked: ${candidates.join(", ")}`);
}

function isValidNutrientRate(rate: unknown): rate is NutrientRate {
  if (typeof rate !== "object" || rate === null) return false;
  const r = rate as Record<string, unknown>;
  return (
    typeof r.caloriesPerG === "number" && Number.isFinite(r.caloriesPerG) && r.caloriesPerG >= 0 && r.caloriesPerG <= 10 &&
    typeof r.proteinPerG === "number" && Number.isFinite(r.proteinPerG) && r.proteinPerG >= 0 && r.proteinPerG <= 1.2 &&
    typeof r.carbsPerG === "number" && Number.isFinite(r.carbsPerG) && r.carbsPerG >= 0 && r.carbsPerG <= 1.2 &&
    typeof r.fatPerG === "number" && Number.isFinite(r.fatPerG) && r.fatPerG >= 0 && r.fatPerG <= 1.2 &&
    typeof r.fiberPerG === "number" && Number.isFinite(r.fiberPerG) && r.fiberPerG >= 0 && r.fiberPerG <= 1.2 &&
    typeof r.sodiumPerG === "number" && Number.isFinite(r.sodiumPerG) && r.sodiumPerG >= 0 && r.sodiumPerG <= 1_000 &&
    typeof r.sugarPerG === "number" && Number.isFinite(r.sugarPerG) && r.sugarPerG >= 0 && r.sugarPerG <= 1.2
  );
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function singularize(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith("oes")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

function loadIndex(): LocalUsdaIndex {
  if (cachedIndex) return cachedIndex;

  const compressed = readFileSync(resolveDatasetPath());
  const parsed = JSON.parse(gunzipSync(compressed).toString("utf8")) as CompiledUsdaPayload;
  const items: IndexedUsdaFood[] = [];

  for (const raw of parsed.foods ?? []) {
    if (!isValidNutrientRate(raw.nutrientRate)) continue;

    const lowerName = raw.foodName.toLowerCase();
    const commaIdx = lowerName.indexOf(",");
    const headName = (commaIdx === -1 ? lowerName : lowerName.slice(0, commaIdx)).trim();

    items.push({
      result: {
        providerId: String(raw.fdcId),
        foodName: raw.foodName,
        brandName: null,
        defaultWeightG: raw.defaultWeightG > 0 ? raw.defaultWeightG : 100,
        nutrientRate: raw.nutrientRate,
        dataSource: "usda",
      },
      dataTypePriority: DATA_TYPE_PRIORITY[raw.dataType] ?? 2,
      lowerName,
      headName,
      headTokens: tokenize(headName),
      tokens: tokenize(lowerName),
    });
  }

  cachedIndex = {
    release: parsed.release ?? "2026-10-29",
    count: items.length,
    items,
  };
  return cachedIndex;
}

export function getLocalUsdaDatasetMeta(): { release: string; count: number } {
  const index = loadIndex();
  return { release: index.release, count: index.count };
}

export function searchLocalUsdaFoods(query: string, limit = 8): FoodSearchResult[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) return [];

  const queryTokens = tokenize(normalized);
  if (queryTokens.length === 0) return [];

  const tokenVariants = queryTokens.map((token) => {
    const singular = singularize(token);
    return singular !== token ? [token, singular] : [token];
  });
  const singularPhrase = queryTokens.map(singularize).join(" ");

  const index = loadIndex();
  const scored: Array<{ score: number; item: IndexedUsdaFood }> = [];

  for (const item of index.items) {
    let exactTokenCount = 0;
    let prefixTokenCount = 0;
    let headTokenCount = 0;
    let matchedAll = true;

    for (const variants of tokenVariants) {
      let matchedExact = false;
      let matchedPrefix = false;

      for (const variant of variants) {
        if (item.tokens.includes(variant)) {
          matchedExact = true;
          break;
        }
      }

      if (!matchedExact) {
        for (const candidateToken of item.tokens) {
          for (const variant of variants) {
            if (candidateToken.startsWith(variant)) {
              matchedPrefix = true;
              break;
            }
          }
          if (matchedPrefix) break;
        }
      }

      if (!matchedExact && !matchedPrefix) {
        matchedAll = false;
        break;
      }

      if (matchedExact) {
        exactTokenCount++;
      } else {
        prefixTokenCount++;
      }

      for (const variant of variants) {
        if (item.headTokens.some((headToken) => headToken.startsWith(variant))) {
          headTokenCount++;
          break;
        }
      }
    }

    if (!matchedAll) continue;

    let score = 0;
    if (item.lowerName === normalized || item.lowerName === singularPhrase) {
      score += 10_000;
    } else if (item.headName === normalized || item.headName === singularPhrase) {
      score += 5_000;
    } else if (item.lowerName.startsWith(normalized) || item.lowerName.startsWith(singularPhrase)) {
      score += 2_000;
    }

    if (item.lowerName.includes(normalized) || item.lowerName.includes(singularPhrase)) {
      score += 400;
    }

    score += exactTokenCount * 500 + prefixTokenCount * 50 + headTokenCount * 200;
    score += (2 - item.dataTypePriority) * 30;
    score -= item.lowerName.length * 0.5;

    scored.push({ score, item });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.item.dataTypePriority - b.item.dataTypePriority ||
      a.item.lowerName.length - b.item.lowerName.length,
  );

  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.item.result);
}
