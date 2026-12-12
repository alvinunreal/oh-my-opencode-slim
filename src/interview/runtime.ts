import type { InterviewMessage } from './types';

export interface InterviewSessionRuntime {
  messages(sessionID: string): Promise<InterviewMessage[]>;
  notify(sessionID: string, text: string): Promise<void>;
  continue(
    sessionID: string,
    text: string,
    model?: { providerID: string; modelID: string },
  ): Promise<void>;
  rename(sessionID: string, title: string): Promise<void>;
}
