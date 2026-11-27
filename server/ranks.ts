export const tiers = [
  { name: "Bronze", min: 0 },
  { name: "Silver", min: 1100 },
  { name: "Gold", min: 1300 },
  { name: "Platinum", min: 1500 },
  { name: "Diamond", min: 1700 },
  { name: "Master", min: 1900 },
  { name: "Grandmaster", min: 2100 },
  { name: "Legend", min: 2300 },
];
export const divisionNames = ["III", "II", "I"];
export function rankFor(rating: number) {
  const index = Math.max(
    0,
    tiers.findLastIndex((t) => rating >= t.min),
  );
  const current = tiers[index],
    upper = tiers[index + 1];
  if (!upper) return { tier: current.name, division: "" };
  const fraction = (rating - current.min) / (upper.min - current.min);
  return {
    tier: current.name,
    division:
      divisionNames[
        Math.max(
          0,
          Math.min(
            divisionNames.length - 1,
            Math.floor(fraction * divisionNames.length),
          ),
        )
      ],
  };
}
