// Helpers every outbound adapter of this package needs (ADR-0056 decision 6): a body read with a size cap and the
// `Retry-After` header in milliseconds. The SRP adapter is the first to use them from here; the DOI and OpenAlex adapters
// still hold their own copies (backlog: move them here).

/** Thrown by `readCapped` when a body is larger than allowed. */
export class BodyTooLarge extends Error {
  constructor() {
    super('too-large');
  }
}

/** The body as text, refused past `max` bytes (by `content-length` first, then while reading). */
export async function readCapped(response: Response, max: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel();
    throw new BodyTooLarge();
  }
  if (!response.body) return '';
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** `Retry-After` in milliseconds (seconds or an HTTP date), or `undefined`. */
export function retryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;
  if (/^\d{1,6}$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(at - now, 0);
}

/** A status worth asking again: rate limited, or a server error. */
export const retryableStatus = (status: number) => status === 429 || status >= 500;
