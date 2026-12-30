/** Review dial: `?name=` within [min, max], else the default. */
export const urlNumber = (
  name: string,
  fallback: number,
  min: number,
  max: number,
  search = typeof window === "undefined" ? "" : window.location.search,
): number => {
  const text = new URLSearchParams(search).get(name)?.trim();
  // Number("") is 0, which would switch off any dial that allows 0.
  if (text === undefined || text === "") return fallback;
  const requested = Number(text);
  return Number.isFinite(requested) && requested >= min && requested <= max ? requested : fallback;
};
