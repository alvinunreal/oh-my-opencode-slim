import type { ApplyPatchErrorCode, ApplyPatchErrorKind } from './types';

// Match the native patch tool’s failure wording.
const APPLY_PATCH_ERROR_PREFIX: Record<ApplyPatchErrorKind, string> = {
  blocked: 'patch blocked',
  delegated: 'patch delegated',
  validation: 'patch validation failed',
  verification: 'patch verification failed',
  internal: 'patch internal error',
};

const APPLY_PATCH_ERROR_CODE: Record<ApplyPatchErrorKind, ApplyPatchErrorCode> =
  {
    blocked: 'outside_workspace',
    delegated: 'host_path_resolution',
    validation: 'malformed_patch',
    verification: 'verification_failed',
    internal: 'internal_unexpected',
  };

export class ApplyPatchError extends Error {
  readonly code: ApplyPatchErrorCode;

  constructor(
    readonly kind: ApplyPatchErrorKind,
    message: string,
    cause?: unknown,
  ) {
    super(`${APPLY_PATCH_ERROR_PREFIX[kind]}: ${message}`, { cause });
    this.name = 'ApplyPatchError';
    this.code = APPLY_PATCH_ERROR_CODE[kind];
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
