import type { SpecialistRole } from '../config/agent-roles';

/** Dispatch guidance passed to the host as agent.description. */
export const SPECIALIST_DESCRIPTIONS: Readonly<Record<SpecialistRole, string>> =
  {
    explorer:
      'Trace bugs; search code, official docs and current APIs in parallel. Read-only findings, not code review or sign-off. Use known paths and facts directly.',
    oracle:
      'Code review and readiness advice, including read-only audits. Major architecture, high-risk trade-offs, simplification or debugging after two failed fixes. Not for routine verification.',
    designer:
      'Delegate all UI/UX: layout, hierarchy, motion, styling and responsive behavior. Review user-facing copy separately without changing visuals.',
    fixer:
      'Use for bounded multi-file or mechanical edits. Not for investigation, design judgment, small clear fixes, or context-heavy writing.',
    observer:
      'Analyze images, PDFs or diagrams, not plain text. Send the full file path and goal; requires a vision-capable model.',
  };
