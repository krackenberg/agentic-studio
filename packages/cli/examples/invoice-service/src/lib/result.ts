export type AppErrorCode = "NOT_FOUND" | "INVALID_INPUT" | "INVALID_STATE" | "SEND_FAILED";

export interface AppError {
  code: AppErrorCode;
  message: string;
}

export type Result<T, E = AppError> = { ok: true; value: T } | { ok: false; error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

export const err = (code: AppErrorCode, message: string): Result<never, AppError> => ({
  ok: false,
  error: { code, message },
});
