-- Primary USDA FoodData Central (2026-10-29) reference catalog & ranked search RPC.

create extension if not exists pg_trgm;

create table if not exists public.usda_foods (
  fdc_id integer primary key,
  food_name text not null check (char_length(food_name) between 1 and 250),
  data_type text not null check (data_type in ('foundation_food', 'sr_legacy_food', 'survey_fndds_food')),
  default_weight_g numeric not null default 100 check (default_weight_g > 0 and default_weight_g <= 100000),
  calories_per_g numeric not null check (calories_per_g >= 0 and calories_per_g <= 10),
  protein_per_g numeric not null default 0 check (protein_per_g >= 0 and protein_per_g <= 1.2),
  carbs_per_g numeric not null default 0 check (carbs_per_g >= 0 and carbs_per_g <= 1.2),
  fat_per_g numeric not null default 0 check (fat_per_g >= 0 and fat_per_g <= 1.2),
  fiber_per_g numeric not null default 0 check (fiber_per_g >= 0 and fiber_per_g <= 1.2),
  sodium_per_g numeric not null default 0 check (sodium_per_g >= 0 and sodium_per_g <= 1000),
  sugar_per_g numeric not null default 0 check (sugar_per_g >= 0 and sugar_per_g <= 1.2),
  dataset_release text not null default '2026-10-29',
  search_vector tsvector generated always as (to_tsvector('english', food_name)) stored,
  updated_at timestamptz not null default now()
);

create index if not exists usda_foods_search_vector_idx
  on public.usda_foods using gin (search_vector);

create index if not exists usda_foods_name_trgm_idx
  on public.usda_foods using gin (lower(food_name) gin_trgm_ops);

create index if not exists usda_foods_name_prefix_idx
  on public.usda_foods (lower(food_name) text_pattern_ops);

alter table public.usda_foods enable row level security;

drop policy if exists "USDA reference foods are readable by authenticated users" on public.usda_foods;
create policy "USDA reference foods are readable by authenticated users"
  on public.usda_foods for select to authenticated
  using (true);

create or replace function public.search_usda_foods(p_query text, p_limit integer default 8)
returns table (
  fdc_id integer,
  food_name text,
  data_type text,
  default_weight_g numeric,
  calories_per_g numeric,
  protein_per_g numeric,
  carbs_per_g numeric,
  fat_per_g numeric,
  fiber_per_g numeric,
  sodium_per_g numeric,
  sugar_per_g numeric
)
language plpgsql
stable
security invoker
set search_path = public, extensions
as $$
declare
  v_raw text := trim(coalesce(p_query, ''));
  v_q text := lower(v_raw);
  v_clean text := trim(regexp_replace(v_q, '[^a-z0-9]+', ' ', 'g'));
  v_escaped text := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  v_prefix text := v_escaped || '%';
  v_like text := '%' || v_escaped || '%';
  v_limit integer := least(greatest(coalesce(p_limit, 8), 1), 25);
  v_tsq tsquery;
  v_prefix_tsq tsquery;
  v_prefix_expr text;
begin
  if char_length(v_q) < 2 then
    return;
  end if;

  v_tsq := websearch_to_tsquery('english', replace(v_raw, '-', ' '));

  select string_agg(tok || ':*', ' & ')
  into v_prefix_expr
  from (
    select tok
    from unnest(regexp_split_to_array(v_clean, '\s+')) as tok
    where char_length(tok) >= 2
      and to_tsvector('english', tok) <> ''::tsvector
    limit 6
  ) t;

  if v_prefix_expr is not null and v_prefix_expr <> '' then
    v_prefix_tsq := to_tsquery('english', v_prefix_expr);
  end if;

  if char_length(v_q) < 3 then
    return query
    select
      u.fdc_id,
      u.food_name,
      u.data_type,
      u.default_weight_g,
      u.calories_per_g,
      u.protein_per_g,
      u.carbs_per_g,
      u.fat_per_g,
      u.fiber_per_g,
      u.sodium_per_g,
      u.sugar_per_g
    from public.usda_foods u
    where lower(u.food_name) like v_prefix escape '\'
       or (v_tsq <> ''::tsquery and u.search_vector @@ v_tsq)
    order by
      (lower(u.food_name) = v_q) desc,
      (split_part(lower(u.food_name), ',', 1) = v_q) desc,
      (lower(u.food_name) like v_prefix escape '\') desc,
      case u.data_type
        when 'foundation_food' then 0
        when 'sr_legacy_food' then 1
        else 2
      end asc,
      char_length(u.food_name) asc,
      u.fdc_id asc
    limit v_limit;
    return;
  end if;

  return query
  with candidates as (
    select u.*
    from public.usda_foods u
    where v_tsq <> ''::tsquery and u.search_vector @@ v_tsq
    union
    select u.*
    from public.usda_foods u
    where v_prefix_tsq is not null and u.search_vector @@ v_prefix_tsq
    union
    select u.*
    from public.usda_foods u
    where lower(u.food_name) like v_like escape '\'
    union
    select u.*
    from public.usda_foods u
    where lower(u.food_name) % v_q
  )
  select
    c.fdc_id,
    c.food_name,
    c.data_type,
    c.default_weight_g,
    c.calories_per_g,
    c.protein_per_g,
    c.carbs_per_g,
    c.fat_per_g,
    c.fiber_per_g,
    c.sodium_per_g,
    c.sugar_per_g
  from candidates c
  cross join lateral (select lower(c.food_name) as lname) norm
  order by
    (norm.lname = v_q) desc,
    (split_part(norm.lname, ',', 1) = v_q) desc,
    (norm.lname like v_prefix escape '\') desc,
    (
      coalesce(ts_rank_cd(c.search_vector, coalesce(v_prefix_tsq, v_tsq)), 0)
      + similarity(norm.lname, v_q)
    ) desc,
    case c.data_type
      when 'foundation_food' then 0
      when 'sr_legacy_food' then 1
      else 2
    end asc,
    char_length(c.food_name) asc,
    c.fdc_id asc
  limit v_limit;
end;
$$;

revoke all on function public.search_usda_foods(text, integer) from public, anon;
grant execute on function public.search_usda_foods(text, integer) to authenticated, service_role;
