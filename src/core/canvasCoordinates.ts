// Beyond safe integer precision, decimal rounding only risks overflow.
export function roundCoordinate(n: number): number {
  return Math.abs(n) >= Number.MAX_SAFE_INTEGER ? n : Math.round(n * 10) / 10;
}
