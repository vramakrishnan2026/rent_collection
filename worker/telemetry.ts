export type DependencyLogger = (entry: string) => void;

/**
 * Emits a small, PII-free timing event for an outbound dependency call.
 * Never records URLs, headers, request/response bodies, IDs, or error messages.
 */
export async function measureDependency<T>(
  service: string,
  operation: string,
  action: () => Promise<T>,
  logger: DependencyLogger = (entry) => console.log(entry),
): Promise<T> {
  const startedAt = Date.now();
  let outcome = "ok";
  let statusCode: number | undefined;
  try {
    const result = await action();
    if (result instanceof Response) {
      statusCode = result.status;
      if (!result.ok) outcome = "http_error";
    }
    return result;
  } catch (error) {
    outcome = "error";
    throw error;
  } finally {
    logger(JSON.stringify({
      event: "dependency_timing",
      service,
      operation,
      duration_ms: Math.max(0, Date.now() - startedAt),
      outcome,
      ...(statusCode === undefined ? {} : { status_code: statusCode }),
    }));
  }
}
