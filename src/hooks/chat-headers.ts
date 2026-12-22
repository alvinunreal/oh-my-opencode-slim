/** Copilot routing header stamped by the native model.request bridge. */
export const CHAT_INITIATOR_HEADER_NAME = 'x-initiator';
export const CHAT_INITIATOR_HEADER_AGENT = 'agent';

/** Copilot providers that distinguish user- and agent-initiated requests. */
export function isCopilotProvider(providerID: string): boolean {
  return (
    providerID === 'github-copilot' ||
    providerID === 'github-copilot-enterprise'
  );
}
