import { z } from "zod";
import { apiErrorResponse, ApiError } from "@/lib/api";
import { FoodSearchError, searchFoods } from "@/lib/food-search";
import { claimRateLimit } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

const querySchema = z.string().trim().min(2).max(100);

export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new ApiError(401, "Authentication is required.", "unauthorized");

    const query = querySchema.safeParse(new URL(request.url).searchParams.get("q"));
    if (!query.success) throw new ApiError(400, "Search must be between 2 and 100 characters.", "invalid_query");

    await claimRateLimit({
      key: `food_search:${user.id}`,
      windowSeconds: 60,
      limit: 40,
      message: "You are searching very quickly. Please pause a few seconds and try again.",
    });

    const result = await searchFoods(query.data, { supabase, signal: request.signal });
    const headers: HeadersInit = result.degraded
      ? { "Cache-Control": "no-store" }
      : { "Cache-Control": "private, max-age=60" };

    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof FoodSearchError) {
      return apiErrorResponse(new ApiError(
        error.retryable ? 429 : 503,
        error.message,
        error.retryable ? "food_search_rate_limited" : "food_search_unavailable",
      ));
    }
    return apiErrorResponse(error);
  }
}
