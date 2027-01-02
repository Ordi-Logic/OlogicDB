/** Décimal exact : `units` × 10^-`scale`. Les montants ne passent jamais par des flottants. */
export interface Decimal {
  units: bigint;
  scale: number;
}

const NUMBER = /^\s*(-)?(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?\s*$/;

export function parseDecimal(value: unknown): Decimal | null {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null;
  const match = NUMBER.exec(String(value));
  if (!match) return null;
  const [, sign, integer, fraction = '', exponent = '0'] = match;
  let scale = fraction.length - Number(exponent);
  let units = BigInt(integer + fraction);
  if (scale < 0) {
    units *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { units: sign ? -units : units, scale };
}

const rescale = (d: Decimal, scale: number) => d.units * 10n ** BigInt(scale - d.scale);

export function add(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { units: rescale(a, scale) + rescale(b, scale), scale };
}

export function compare(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const x = rescale(a, scale);
  const y = rescale(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Moyenne : quatre décimales de plus que la somme, arrondie au plus proche. */
export function divide(sum: Decimal, count: number): Decimal {
  const scale = sum.scale + 4;
  const value = rescale(sum, scale);
  const divisor = BigInt(count);
  const half = divisor / 2n;
  return { units: (value < 0n ? value - half : value + half) / divisor, scale };
}

/** Sans zéros inutiles à droite : `5.00` et `5` donnent le même texte. */
export function formatDecimal({ units, scale }: Decimal): string {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, '0');
  const integer = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}
