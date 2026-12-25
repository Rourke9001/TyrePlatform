export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function retryQuery(failures: number, error: unknown): boolean {
  return (
    failures < 3 &&
    !(
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403 || error.code === "auth_unavailable")
    )
  );
}
