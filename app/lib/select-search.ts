/** Ignore case, accents and Arabic vowel marks while keeping the stored labels unchanged. */
export function normalizeOptionSearch(value: string): string {
  return value.normalize("NFKD").replace(/[\p{M}\u0640]/gu, "").toLocaleLowerCase().trim();
}

export function matchesOptionSearch(label: string, query: string): boolean {
  const text = normalizeOptionSearch(label);
  return normalizeOptionSearch(query).split(/\s+/u).every(term => text.includes(term));
}
