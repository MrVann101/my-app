const caloriesPerGram: Record<string, number> = {
  chicken: 2.2,
  "fried chicken": 2.4,
  "chicken breast": 1.65,
  egg: 1.55,
  "boiled egg": 1.55,
  rice: 1.3,
  "white rice": 1.3,
  apple: 0.52,
  banana: 0.89,
  garlic: 1.49,
  carrot: 0.41,
  cucumber: 0.15,
  onion: 0.4,
  orange: 0.47,
  potato: 0.77,
  tomato: 0.18,
  pizza: 2.66,
  salmon: 2.08,
  steak: 2.5,
  bread: 2.65,
  toast: 2.65,
  burger: 2.5,
  salad: 0.4,
  milk: 0.6,
  oats: 3.89,
};

export function getFoodEstimateCaloriesPerGram(foodName: string): number | null {
  const normalized = foodName.trim().toLocaleLowerCase();
  if (Object.prototype.hasOwnProperty.call(caloriesPerGram, normalized)) return caloriesPerGram[normalized];

  const singular = normalized.endsWith("ies")
    ? `${normalized.slice(0, -3)}y`
    : normalized.endsWith("oes")
      ? normalized.slice(0, -2)
      : normalized.endsWith("s")
        ? normalized.slice(0, -1)
        : normalized;
  return Object.prototype.hasOwnProperty.call(caloriesPerGram, singular) ? caloriesPerGram[singular] : null;
}
