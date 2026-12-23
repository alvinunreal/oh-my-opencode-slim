import { describe, expect, test } from 'bun:test';
import {
  CHAT_INITIATOR_HEADER_AGENT,
  CHAT_INITIATOR_HEADER_NAME,
  isCopilotProvider,
} from './chat-headers';

// Native request behavior and disabled_hooks coverage live in
// src/v2/setup-chat-headers.test.ts and src/v2/setup.e2e.test.ts.
describe('Copilot header helpers', () => {
  test('exports the native initiator header contract', () => {
    expect(CHAT_INITIATOR_HEADER_NAME).toBe('x-initiator');
    expect(CHAT_INITIATOR_HEADER_AGENT).toBe('agent');
  });

  test.each(['github-copilot', 'github-copilot-enterprise'])(
    'recognizes %s',
    (providerID) => {
      expect(isCopilotProvider(providerID)).toBe(true);
    },
  );

  test.each(['anthropic', 'openai', '', 'github-copilot-custom'])(
    'does not match %j',
    (providerID) => {
      expect(isCopilotProvider(providerID)).toBe(false);
    },
  );
});
