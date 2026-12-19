import { describe, expect, it } from 'vitest';
import { backoffDelay } from '../src/backoff.js';

describe('backoffDelay (doc 07 §4)', () => {
  const mid = () => 0.5;

  it('1s → 2s → 4s → 8s … khi random ở giữa (không jitter)', () => {
    expect([0, 1, 2, 3, 4, 5].map((a) => backoffDelay(a, {}, mid))).toEqual([
      1000, 2000, 4000, 8000, 16_000, 32_000,
    ]);
  });

  it('không bao giờ vượt trần 60s', () => {
    expect(backoffDelay(6, {}, mid)).toBe(60_000);
    expect(backoffDelay(20, {}, mid)).toBe(60_000);
    expect(backoffDelay(3, {}, () => 1)).toBeLessThanOrEqual(60_000);
  });

  it('jitter nằm trong ±20%', () => {
    expect(backoffDelay(0, {}, () => 0)).toBe(800);
    expect(backoffDelay(0, {}, () => 0.999999)).toBe(1200);
    expect(backoffDelay(5, {}, () => 0)).toBe(25_600);
    expect(backoffDelay(6, {}, () => 0)).toBe(48_000);
  });

  it('attempt âm được coi như 0', () => {
    expect(backoffDelay(-3, {}, mid)).toBe(1000);
  });
});
