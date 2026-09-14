/**
 * A wait, phrased the way a person would say it.
 *
 * "Try again in 1 minutes" reads as a bug even when the number is right, and
 * rounding 45 seconds up to "a minute" makes someone wait longer than they
 * need to. Seconds stay seconds until a minute is genuinely the clearer unit.
 */
export function describeWait(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds));

  if (total < 60) {
    return `${String(total)} second${total === 1 ? "" : "s"}`;
  }

  const minutes = Math.ceil(total / 60);
  return `${String(minutes)} minute${minutes === 1 ? "" : "s"}`;
}
