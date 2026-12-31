import "server-only";

export class InputError extends Error {
  constructor(readonly status: 400 | 413) {
    super("Invalid request body");
  }
}

// Bound bytes as they arrive, including chunked requests without Content-Length.
export async function readInput(request: Request, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new InputError(413);
  const reader = request.body?.getReader();
  if (!reader) throw new InputError(400);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new InputError(413);
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(400);
  } finally {
    reader.releaseLock();
  }
}
