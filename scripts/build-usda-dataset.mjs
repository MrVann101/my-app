import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultInputDir = path.resolve(scriptDir, "../../datasets/usda-2026-10-29");
const defaultOutputFile = path.resolve(scriptDir, "../data/usda-foods.json.gz");

const ALLOWED_DATA_TYPES = new Set([
  "foundation_food",
  "sr_legacy_food",
  "survey_fndds_food",
]);

const DATA_TYPE_PRIORITY = {
  foundation_food: 0,
  sr_legacy_food: 1,
  survey_fndds_food: 2,
};

const TARGET_NUTRIENT_IDS = new Set([
  1008, // Energy (KCAL)
  2047, // Energy (Atwater General Factors, KCAL)
  2048, // Energy (Atwater Specific Factors, KCAL)
  1062, // Energy (kJ)
  1003, // Protein (G)
  1004, // Total lipid (fat) (G)
  1005, // Carbohydrate, by difference (G)
  1079, // Fiber, total dietary (G)
  1093, // Sodium, Na (MG)
  2000, // Total Sugars (G)
  1063, // Sugars, Total (G)
]);

function parseCliArgs(argv) {
  let inputDir = defaultInputDir;
  let outputFile = defaultOutputFile;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && argv[i + 1]) {
      inputDir = path.resolve(argv[i + 1]);
      i++;
    } else if (argv[i] === "--output" && argv[i + 1]) {
      outputFile = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return { inputDir, outputFile };
}

function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return { fields, inQuotes };
}

function formatFoodTitle(raw) {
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

function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function isValidNutrientRate(rate) {
  return (
    Number.isFinite(rate.caloriesPerG) && rate.caloriesPerG >= 0 && rate.caloriesPerG <= 10 &&
    Number.isFinite(rate.proteinPerG) && rate.proteinPerG >= 0 && rate.proteinPerG <= 1.2 &&
    Number.isFinite(rate.carbsPerG) && rate.carbsPerG >= 0 && rate.carbsPerG <= 1.2 &&
    Number.isFinite(rate.fatPerG) && rate.fatPerG >= 0 && rate.fatPerG <= 1.2 &&
    Number.isFinite(rate.fiberPerG) && rate.fiberPerG >= 0 && rate.fiberPerG <= 1.2 &&
    Number.isFinite(rate.sodiumPerG) && rate.sodiumPerG >= 0 && rate.sodiumPerG <= 1_000 &&
    Number.isFinite(rate.sugarPerG) && rate.sugarPerG >= 0 && rate.sugarPerG <= 1.2
  );
}

/**
 * Fast extraction of the first N columns from simple numeric CSV lines
 * where the leading columns contain no embedded commas or quotes.
 */
function parseLeadingColumns(line, count) {
  const result = [];
  let start = 0;
  for (let col = 0; col < count; col++) {
    const comma = line.indexOf(",", start);
    const raw = comma === -1 ? line.slice(start) : line.slice(start, comma);
    if (raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"') {
      result.push(raw.slice(1, -1));
    } else {
      result.push(raw);
    }
    if (comma === -1) break;
    start = comma + 1;
  }
  return result;
}

async function readKeptFoods(foodCsvPath) {
  const foods = new Map();
  const rl = readline.createInterface({
    input: createReadStream(foodCsvPath, { encoding: "utf8", highWaterMark: 1024 * 1024 }),
    crlfDelay: Infinity,
  });

  let isHeader = true;
  let pendingLine = "";

  for await (const rawLine of rl) {
    const line = pendingLine ? `${pendingLine}\n${rawLine}` : rawLine;
    if (isHeader) {
      isHeader = false;
      continue;
    }

    if (
      !pendingLine &&
      !line.includes("foundation_food") &&
      !line.includes("sr_legacy_food") &&
      !line.includes("survey_fndds_food")
    ) {
      continue;
    }

    const parsed = parseCsvLine(line);
    if (parsed.inQuotes) {
      pendingLine = line;
      continue;
    }
    pendingLine = "";

    const [fdcIdRaw, dataTypeRaw, descriptionRaw] = parsed.fields;
    if (!ALLOWED_DATA_TYPES.has(dataTypeRaw)) continue;

    const fdcId = Number.parseInt(fdcIdRaw, 10);
    if (!Number.isInteger(fdcId) || fdcId <= 0) continue;

    const formatted = formatFoodTitle(descriptionRaw ?? "").slice(0, 250).trim();
    if (!formatted) continue;

    foods.set(fdcId, {
      fdcId,
      foodName: formatted,
      dataType: dataTypeRaw,
      nutrients: {
        kcal1008: null,
        kcal2047: null,
        kcal2048: null,
        kj1062: null,
        protein1003: null,
        fat1004: null,
        carbs1005: null,
        fiber1079: null,
        sodium1093: null,
        sugar2000: null,
        sugar1063: null,
        hasAnyNutrient: false,
      },
    });
  }

  return foods;
}

async function populateNutrients(foodNutrientCsvPath, foods) {
  const rl = readline.createInterface({
    input: createReadStream(foodNutrientCsvPath, { encoding: "utf8", highWaterMark: 1024 * 1024 }),
    crlfDelay: Infinity,
  });

  let isHeader = true;
  let matchedRows = 0;

  for await (const line of rl) {
    if (isHeader) {
      isHeader = false;
      continue;
    }
    if (!line) continue;

    const cols = parseLeadingColumns(line, 4);
    if (cols.length < 4) continue;

    const fdcId = Number.parseInt(cols[1], 10);
    const entry = foods.get(fdcId);
    if (!entry) continue;

    const nutrientId = Number.parseInt(cols[2], 10);
    if (!TARGET_NUTRIENT_IDS.has(nutrientId)) continue;

    const amount = Number.parseFloat(cols[3]);
    if (!Number.isFinite(amount) || amount < 0) continue;

    matchedRows++;
    const n = entry.nutrients;
    n.hasAnyNutrient = true;

    switch (nutrientId) {
      case 1008:
        n.kcal1008 = amount;
        break;
      case 2047:
        n.kcal2047 = amount;
        break;
      case 2048:
        n.kcal2048 = amount;
        break;
      case 1062:
        n.kj1062 = amount;
        break;
      case 1003:
        n.protein1003 = amount;
        break;
      case 1004:
        n.fat1004 = amount;
        break;
      case 1005:
        n.carbs1005 = amount;
        break;
      case 1079:
        n.fiber1079 = amount;
        break;
      case 1093:
        n.sodium1093 = amount;
        break;
      case 2000:
        n.sugar2000 = amount;
        break;
      case 1063:
        n.sugar1063 = amount;
        break;
    }
  }

  return matchedRows;
}

async function main() {
  const { inputDir, outputFile } = parseCliArgs(process.argv.slice(2));
  const foodCsvPath = path.join(inputDir, "food.csv");
  const foodNutrientCsvPath = path.join(inputDir, "food_nutrient.csv");

  const startMs = Date.now();
  const rawFoods = await readKeptFoods(foodCsvPath);
  const matchedNutrientRows = await populateNutrients(foodNutrientCsvPath, rawFoods);

  const countsByType = {
    foundation_food: 0,
    sr_legacy_food: 0,
    survey_fndds_food: 0,
  };
  let skippedNoNutrients = 0;
  let skippedOutOfBounds = 0;
  const compiled = [];

  for (const entry of rawFoods.values()) {
    const n = entry.nutrients;
    if (!n.hasAnyNutrient) {
      skippedNoNutrients++;
      continue;
    }

    const kcalPer100g = n.kcal1008 ?? n.kcal2047 ?? n.kcal2048 ?? (n.kj1062 !== null ? n.kj1062 / 4.184 : 0);
    const sugarPer100g = n.sugar2000 ?? n.sugar1063 ?? 0;

    const nutrientRate = {
      caloriesPerG: round6(kcalPer100g / 100),
      proteinPerG: round6((n.protein1003 ?? 0) / 100),
      carbsPerG: round6((n.carbs1005 ?? 0) / 100),
      fatPerG: round6((n.fat1004 ?? 0) / 100),
      fiberPerG: round6((n.fiber1079 ?? 0) / 100),
      sodiumPerG: round6((n.sodium1093 ?? 0) / 100),
      sugarPerG: round6(sugarPer100g / 100),
    };

    if (!isValidNutrientRate(nutrientRate)) {
      skippedOutOfBounds++;
      continue;
    }

    countsByType[entry.dataType]++;
    compiled.push({
      fdcId: entry.fdcId,
      foodName: entry.foodName,
      dataType: entry.dataType,
      defaultWeightG: 100,
      nutrientRate,
    });
  }

  compiled.sort(
    (a, b) => DATA_TYPE_PRIORITY[a.dataType] - DATA_TYPE_PRIORITY[b.dataType] || a.fdcId - b.fdcId,
  );

  const jsonBuffer = Buffer.from(
    JSON.stringify({
      release: "2026-10-29",
      count: compiled.length,
      foods: compiled,
    }),
    "utf8",
  );
  const gzipBuffer = gzipSync(jsonBuffer, { level: 9 });

  mkdirSync(path.dirname(outputFile), { recursive: true });
  writeFileSync(outputFile, gzipBuffer);

  const sampleTerms = ["chicken breast", "rice, white", "egg, whole", "banana"];
  const samples = {};
  for (const term of sampleTerms) {
    const match = compiled.find((item) => item.foodName.toLowerCase().includes(term));
    if (match) {
      samples[term] = {
        fdcId: match.fdcId,
        foodName: match.foodName,
        dataType: match.dataType,
        caloriesPer100g: round6(match.nutrientRate.caloriesPerG * 100),
        proteinPer100g: round6(match.nutrientRate.proteinPerG * 100),
        carbsPer100g: round6(match.nutrientRate.carbsPerG * 100),
        fatPer100g: round6(match.nutrientRate.fatPerG * 100),
      };
    }
  }

  console.log(
    JSON.stringify(
      {
        inputDir,
        outputFile,
        elapsedMs: Date.now() - startMs,
        rawFoodsMatched: rawFoods.size,
        matchedNutrientRows,
        compiledCount: compiled.length,
        countsByType,
        skippedNoNutrients,
        skippedOutOfBounds,
        uncompressedMB: Number((jsonBuffer.length / (1024 * 1024)).toFixed(2)),
        gzippedKB: Number((gzipBuffer.length / 1024).toFixed(2)),
        samples,
      },
      null,
      2,
    ),
  );
}

await main();
