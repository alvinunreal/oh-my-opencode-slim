// Match the native patch tool’s failure wording.
const ERRORS = {
  blocked: ['outside_workspace', 'patch blocked'],
  delegated: ['host_path_resolution', 'patch delegated'],
  validation: ['malformed_patch', 'patch validation failed'],
  verification: ['verification_failed', 'patch verification failed'],
  internal: ['internal_unexpected', 'patch internal error'],
} as const;
type ErrorKind = keyof typeof ERRORS;

export class ApplyPatchError extends Error {
  readonly code: (typeof ERRORS)[ErrorKind][0];

  constructor(
    readonly kind: ErrorKind,
    message: string,
    cause?: unknown,
  ) {
    const [code, prefix] = ERRORS[kind];
    super(`${prefix}: ${message}`, { cause });
    this.name = 'ApplyPatchError';
    this.code = code;
  }
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ensureApplyPatchError(
  error: unknown,
  context: string,
): ApplyPatchError {
  if (error instanceof ApplyPatchError) {
    return error;
  }

  return new ApplyPatchError(
    'internal',
    `${context}: ${getErrorMessage(error)}`,
    error,
  );
}
