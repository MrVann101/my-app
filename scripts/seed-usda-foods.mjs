import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createClient } from "@supabase/supabase-js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const envFile = new URL("../.env.local", import.meta.url);
try {
  const contents = await readFile(envFile, "utf8");
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^([^#=]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
} catch {
  // CI and hosted environments provide process environment variables directly.
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceRoleKey) {
  throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
}

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const datasetPath = path.resolve(scriptDir, "../data/usda-foods.json.gz");

async function main() {
  const probe = await admin.from("usda_foods").select("fdc_id").limit(1);
  if (probe.error) {
    const msg = probe.error.message ?? "";
    const missingTable =
      probe.error.code === "PGRST205" ||
      probe.error.code === "42P01" ||
      /does not exist|schema cache|Could not find the table/i.test(msg);

    if (missingTable) {
      console.error(
        [
          "STATUS=MIGRATION_PENDING",
          "Table public.usda_foods is not present in Supabase yet.",
          "Apply my-app/supabase/migrations/0026_usda_foods.sql in the Supabase SQL Editor,",
          "then run: npm --prefix my-app run seed:usda-foods",
        ].join("\n"),
      );
      process.exitCode = 2;
      return;
    }

    throw new Error(`Unable to query public.usda_foods: ${msg}`);
  }

  const compressed = await readFile(datasetPath);
  const parsed = JSON.parse(gunzipSync(compressed).toString("utf8"));
  const foods = Array.isArray(parsed.foods) ? parsed.foods : [];
  const release = typeof parsed.release === "string" ? parsed.release : "2026-10-29";

  if (foods.length === 0) {
    throw new Error(`No foods found inside ${datasetPath}. Run npm --prefix my-app run build:usda-data first.`);
  }

  const batchSize = 500;
  let upserted = 0;

  for (let i = 0; i < foods.length; i += batchSize) {
    const chunk = foods.slice(i, i + batchSize).map((item) => ({
      fdc_id: item.fdcId,
      food_name: item.foodName,
      data_type: item.dataType,
      default_weight_g: item.defaultWeightG ?? 100,
      calories_per_g: item.nutrientRate.caloriesPerG,
      protein_per_g: item.nutrientRate.proteinPerG,
      carbs_per_g: item.nutrientRate.carbsPerG,
      fat_per_g: item.nutrientRate.fatPerG,
      fiber_per_g: item.nutrientRate.fiberPerG,
      sodium_per_g: item.nutrientRate.sodiumPerG,
      sugar_per_g: item.nutrientRate.sugarPerG,
      dataset_release: release,
    }));

    const { error } = await admin.from("usda_foods").upsert(chunk, { onConflict: "fdc_id" });
    if (error) {
      throw new Error(`Batch ${Math.floor(i / batchSize) + 1} upsert failed: ${error.message}`);
    }

    upserted += chunk.length;
    if (upserted % 2500 === 0 || upserted === foods.length) {
      console.log(`Seeded ${upserted}/${foods.length} USDA foods...`);
    }
  }

  const { data: verifyRows, error: rpcError } = await admin.rpc("search_usda_foods", {
    p_query: "chicken breast",
    p_limit: 5,
  });
  if (rpcError) {
    throw new Error(`Seeded rows, but search_usda_foods RPC check failed: ${rpcError.message}`);
  }

  console.log(
    JSON.stringify(
      {
        status: "SEEDED",
        release,
        upserted,
        sampleQuery: "chicken breast",
        sampleMatches: (verifyRows ?? []).map((r) => ({
          fdcId: r.fdc_id,
          foodName: r.food_name,
          dataType: r.data_type,
          caloriesPer100g: Math.round(Number(r.calories_per_g) * 100),
        })),
      },
      null,
      2,
    ),
  );
}

await main();
