export const TASK_REJECTION_INSTRUCTION =
  'If a task is outside your role, do not attempt partial work. Return a brief reason to the orchestrator.';

export function appendTaskRejectionInstruction(prompt: string): string {
  return `${prompt}\n\n${TASK_REJECTION_INSTRUCTION}`;
}

/** Direct visual-read guidance for advisory roles when Observer is enabled. */
const VISUAL_READ_INSTRUCTION = 'Read visual files directly when you can.';

export const VISUAL_READ_ROLES = new Set<string>([
  'explorer',
  'oracle',
  'designer',
]);

export function appendVisualReadInstruction(
  prompt: string,
  enabled: boolean,
): string {
  return enabled ? `${prompt}\n\n${VISUAL_READ_INSTRUCTION}` : prompt;
}
