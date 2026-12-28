import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { ConnectForm } from '../apps/desktop/src/components/ConnectForm.js';
import { Onboarding } from '../apps/desktop/src/components/Onboarding.js';
import type { ProviderInfo, PublicConfig } from '../apps/desktop/shared/types.js';

const BUILD_URL = 'wss://build-hub.example/nest/ws';

const config: PublicConfig = {
  hubUrl: BUILD_URL,
  name: 'Nest-Test',
  slots: 2,
  enabledProviders: ['mock.echo'],
  hasToken: false,
};

const providers: ProviderInfo[] = [
  { id: 'mock.echo', label: 'Mock echo', description: 'Test provider', implemented: true },
];

describe('desktop hub URL is display-only', () => {
  test('ConnectForm shows the build-time URL with no editable hub input', () => {
    const html = renderToStaticMarkup(
      createElement(ConnectForm, {
        config,
        providers,
        busy: false,
        onSubmit: () => {},
      }),
    );

    expect(html).toContain(BUILD_URL);
    expect(html).not.toMatch(/<input[^>]*(?:id|name)="hubUrl"/);
    expect(html).not.toMatch(/<input[^>]*type="url"/);
    // Other connection fields remain.
    expect(html).toContain('id="nestName"');
    expect(html).toContain('id="slots"');
    expect(html).toContain('id="token"');
  });

  test('Onboarding shows the build-time URL with no editable hub input', () => {
    const html = renderToStaticMarkup(
      createElement(Onboarding, {
        config,
        busy: false,
        onProvisioned: () => {},
        onAdvanced: () => {},
      }),
    );

    expect(html).toContain(BUILD_URL);
    expect(html).not.toMatch(/<input[^>]*(?:id|name)="hubUrl"/);
    expect(html).not.toMatch(/<input[^>]*(?:id|name)="onb-hub-url"/);
    expect(html).not.toMatch(/<input[^>]*type="url"/);
    // Other onboarding fields remain.
    expect(html).toContain('id="onb-api-key"');
    expect(html).toContain('id="onb-name"');
  });
});
