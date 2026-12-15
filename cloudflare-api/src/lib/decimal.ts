/**
 * Exact decimal helpers for financial values.
 *
 * Keep money as canonical decimal strings at API/storage boundaries and use bigint
 * scaled integers internally. Never convert a financial value through Number.
 * Callers must select the scale from the field/currency contract (e.g. 2 for LKR
 * payroll fields, 5 for percentage tax rates where applicable).
 */

export type DecimalString = string & { readonly __decimalString: unique symbol };

const DECIMAL_PATTERN = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/;

export function toMinorUnits(value: string, scale: number): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 9) {
    throw new RangeError("Decimal scale must be an integer between 0 and 9");
  }
  const input = value.trim();
  const match = DECIMAL_PATTERN.exec(input);
  if (!match) throw new TypeError("Invalid decimal value");

  const [, sign, whole, fraction = ""] = match;
  if (fraction.length > scale) {
    throw new RangeError(`Value has more than ${scale} decimal places`);
  }

  const factor = 10n ** BigInt(scale);
  const fractional = (fraction + "0".repeat(scale)).slice(0, scale);
  const magnitude = BigInt(whole) * factor + BigInt(fractional || "0");
  return sign === "-" ? -magnitude : magnitude;
}

export function fromMinorUnits(value: bigint, scale: number): DecimalString {
  if (!Number.isInteger(scale) || scale < 0 || scale > 9) {
    throw new RangeError("Decimal scale must be an integer between 0 and 9");
  }
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const whole = magnitude / factor;
  if (scale === 0) return `${negative ? "-" : ""}${whole}` as DecimalString;

  const fraction = (magnitude % factor).toString().padStart(scale, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}` as DecimalString;
}

export function addDecimals(left: string, right: string, scale: number): DecimalString {
  return fromMinorUnits(toMinorUnits(left, scale) + toMinorUnits(right, scale), scale);
}

export function compareDecimals(left: string, right: string, scale: number): -1 | 0 | 1 {
  const a = toMinorUnits(left, scale);
  const b = toMinorUnits(right, scale);
  return a < b ? -1 : a > b ? 1 : 0;
}
