function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

// Park–Miller minimal standard. The product stays below 2^53 at every step.
function parkMiller(seed: number): () => number {
  const modulus = 2147483647;
  let state = Math.trunc(finite(seed)) % (modulus - 1);
  if (state <= 0) state += modulus - 1;
  function next(): number {
    state = state * 16807 % modulus;
    return (state - 1) / (modulus - 1);
  }
  // Decorrelate the first marks of consecutively numbered cards.
  next();
  next();
  return next;
}

function drawable(width: number, height: number): boolean {
  return width > 0 && height > 0 && Math.max(width, height) <= Number.MAX_SAFE_INTEGER;
}

function point(x: number, y: number): string {
  return `${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`;
}

/** Closed paper silhouette. Roughness is the maximum deviation in px. */
export function buildWobblyFramePath(width: number, height: number, radius = 12, seed = 1, roughness = 1.25): string {
  if (!drawable(width, height)) return '';
  const random = parkMiller(seed);
  const amplitude = Math.min(Math.max(0, finite(roughness)), width / 12, height / 12);
  const inset = amplitude;
  const w = width - 2 * inset, h = height - 2 * inset;
  const r = Math.min(Math.max(0, finite(radius)), w / 2, h / 2);
  const sides = [
    [inset, inset, 1, 0, w],
    [width - inset, inset, 0, 1, h],
    [width - inset, height - inset, -1, 0, w],
    [inset, height - inset, 0, -1, h],
  ] as const;
  const path: string[] = [];
  for (const [x, y, dx, dy, length] of sides) {
    function at(along: number, depth = 0): string {
      return point(x + dx * along - dy * depth, y + dy * along + dx * depth);
    }

    if (!path.length) path.push('M', at(r));
    const span = length - 2 * r;
    if (amplitude === 0) {
      path.push('L', at(length - r));
    } else if (span > 0) {
      // Long shallow bows share tangents with their neighbours and the corners.
      const steps = Math.min(64, Math.max(2, Math.ceil(span / 36)));
      const stride = span / steps;
      const wobble = Math.min(amplitude, stride / 5);
      let depth = 0;
      for (let i = 1; i <= steps; i++) {
        const end = r + i * stride;
        const next = i === steps ? 0 : (2 * random() - 1) * wobble;
        path.push('C', at(end - 2 * stride / 3, depth), at(end - stride / 3, next), at(end, next));
        depth = next;
      }
    }
    if (r > 0) {
      const handle = 0.55228475 * r + (random() - 0.5) * Math.min(amplitude, r * 0.2);
      path.push('C', at(length - r + handle), at(length, r - handle), at(length, r));
    }
  }
  return path.join(' ') + ' Z';
}

/** Three straight sides and a torn bottom edge, closed for clipping. */
export function buildTornEdgePath(width: number, height: number, seed = 1): string {
  if (!drawable(width, height)) return '';
  const random = parkMiller(seed);
  const steps = Math.min(512, Math.max(4, Math.ceil(width / 3.5)));
  const depth = Math.min(10, height / 5, width / 5);
  const path = ['M', '0 0', 'L', point(width, 0), 'L', point(width, height)];
  // Slowly drifting tear line plus short, sharper fibre breaks.
  let drift = random();
  for (let i = 1; i < steps; i++) {
    drift = drift * 0.75 + random() * 0.25;
    const x = width * (1 - (i + random() * 0.7 - 0.35) / steps);
    const tear = drift * 0.55 + random() ** 2 * 0.45;
    path.push('L', point(x, height - tear * depth));
  }
  path.push('L', point(0, height), 'Z');
  return path.join(' ');
}
