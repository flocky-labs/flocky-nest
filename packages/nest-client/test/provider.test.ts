import { describe, expect, it } from 'vitest';
import { acceptsOffer, extensionOf } from '../src/provider.js';
import { createMockProvider } from '../src/mock-provider.js';
import type { CapabilityProvider, TaskOfferPayload } from '../src/provider.js';

const offerOf = (over: Partial<TaskOfferPayload> = {}): TaskOfferPayload => ({
  type: 'task_offer',
  task_id: 't1',
  capability_id: 'cap',
  title: '',
  bid_deadline_ms: 0,
  inputs: [{ file_id: 'f1', bytes: 1 }],
  ...over,
});

const providerWith = (over: Partial<CapabilityProvider> = {}): CapabilityProvider => ({
  ...createMockProvider(),
  capabilityId: 'cap',
  accepts: { input_max_mb: 25, formats: ['png'] },
  ...over,
});

describe('acceptsOffer — D10: file_id không suy được đuôi thì chấp nhận', () => {
  it('file_id UUID (không có đuôi) → chấp nhận dù formats là ["png"]', () => {
    const verdict = acceptsOffer(providerWith(), offerOf());
    expect(verdict).toEqual({ ok: true });
  });

  it('file name có đuôi sai → input_format_unsupported', () => {
    const verdict = acceptsOffer(providerWith(), offerOf({
      inputs: [{ file_id: 'f1', name: 'photo.jpg', bytes: 1 }],
    }));
    expect(verdict).toEqual({ ok: false, reason: 'input_format_unsupported' });
  });

  it('file name đuôi đúng → chấp nhận', () => {
    const verdict = acceptsOffer(providerWith(), offerOf({
      inputs: [{ file_id: 'f1', name: 'photo.PNG', bytes: 1 }],
    }));
    expect(verdict).toEqual({ ok: true });
  });

  it('capability mismatch → capability_mismatch', () => {
    const verdict = acceptsOffer(providerWith(), offerOf({ capability_id: 'khac' }));
    expect(verdict).toEqual({ ok: false, reason: 'capability_mismatch' });
  });

  it('input quá lớn → input_too_large', () => {
    const verdict = acceptsOffer(providerWith(), offerOf({
      inputs: [{ file_id: 'f1', bytes: 26 * 1024 * 1024 }],
    }));
    expect(verdict).toEqual({ ok: false, reason: 'input_too_large' });
  });
});

describe('extensionOf', () => {
  it('tách đuôi, lowercase, bỏ query/path', () => {
    expect(extensionOf('a/b/Photo.PNG')).toBe('png');
    expect(extensionOf('noext')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
    expect(extensionOf('x.tar.gz')).toBe('gz');
  });
});
