/** Empty selections mean all values. Multiple choices match with OR. */
export function matchesFilter(selection: readonly string[], candidate: string | number): boolean {
  return selection.length === 0 || selection.includes(String(candidate));
}

export function matchesAnyFilter(selection: readonly string[], candidates: readonly (string | number)[]): boolean {
  return selection.length === 0 || candidates.some(candidate => selection.includes(String(candidate)));
}

export function toggleFilterValue(selection: readonly string[], value: string): string[] {
  return selection.includes(value) ? selection.filter(item => item !== value) : [...new Set([...selection, value])];
}
