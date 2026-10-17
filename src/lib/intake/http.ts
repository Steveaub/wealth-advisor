/** Bounded streaming reads; limits apply even without a Content-Length header. */
export async function readText(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  ms = 5000,
): Promise<string> {
  if (!stream) throw new Error('EMPTY');
  const reader = stream.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let size = 0;
  const chunks: Uint8Array[] = [];
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT')), ms);
  });
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('SIZE');
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let index = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, index);
      index += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
  }
}
