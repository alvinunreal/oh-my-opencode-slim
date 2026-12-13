import { mock } from 'bun:test';
import type { InterviewSessionRuntime } from './runtime';
import type { InterviewMessage } from './types';

export function createMockContext(overrides?: {
  directory?: string;
  messagesData?: InterviewMessage[];
  promptImpl?: (text: string, resume: boolean) => Promise<unknown>;
}) {
  const messages = overrides?.messagesData ?? [];
  const runtime = {
    messages: mock(async () => messages),
    notify: mock(async (_sessionID: string, text: string) => {
      await overrides?.promptImpl?.(text, false);
    }),
    continue: mock(async (_sessionID: string, text: string) => {
      await overrides?.promptImpl?.(text, true);
    }),
    rename: mock(async (_sessionID: string, _title: string) => {}),
  } satisfies InterviewSessionRuntime;
  return { directory: overrides?.directory ?? '/test/directory', runtime };
}
