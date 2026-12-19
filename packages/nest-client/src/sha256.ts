import { createHash, timingSafeEqual } from 'node:crypto';

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** So sánh sha256 dạng hex, không rò rỉ thời gian; chấp nhận hoa/thường. */
export function sha256Matches(data: Uint8Array, expectedHex: string): boolean {
  const actual = Buffer.from(sha256Hex(data), 'hex');
  const expected = Buffer.from(expectedHex.trim().toLowerCase(), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
