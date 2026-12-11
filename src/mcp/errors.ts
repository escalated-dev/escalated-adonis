/**
 * A JSON-RPC 2.0 error answered in place of a result: an unknown method or
 * tool, or params the method cannot use. Tool failures are not this: they are
 * results with `isError`, so the model can read them and try again.
 */
export class JsonRpcError extends Error {
  static readonly PARSE_ERROR = -32700
  static readonly INVALID_REQUEST = -32600
  static readonly METHOD_NOT_FOUND = -32601
  static readonly INVALID_PARAMS = -32602
  static readonly INTERNAL_ERROR = -32603

  constructor(
    readonly code: number,
    message: string,
    readonly data: unknown = null
  ) {
    super(message)
  }

  toError(): { code: number; message: string; data?: unknown } {
    const error: { code: number; message: string; data?: unknown } = {
      code: this.code,
      message: this.message,
    }
    if (this.data !== null && this.data !== undefined) error.data = this.data
    return error
  }
}

/**
 * A tool call that could not be carried out (a ticket the agent cannot see,
 * a setting that is off, a refused status change). Answered as a tool result
 * with `isError: true` and this message, which the model reads.
 */
export class ToolError extends Error {}
