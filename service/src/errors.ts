export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly actualCredits?: number,
  ) {
    super(message);
  }
}

export function safeMessage(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof AppError) return { status: error.status, code: error.code, message: error.message };
  return { status: 500, code: "internal_error", message: "The request could not be completed." };
}
