/**
 * For the opt-in connectivity check only (scripts/verify-gemini.ts --show-provider-error): Google's
 * error message for a failed fictional request, made safe to print. The app never prints it.
 * Anything shaped like a Google API key, and the configured key itself, are removed; control
 * characters are dropped; and the result is cut to 500 characters.
 */
export function redactProviderMessage(message: unknown, key: string | undefined): string | null {
  if (typeof message !== 'string' || !message.trim()) return null;
  let text = message;
  if (key && key.length >= 8) text = text.split(key).join('[redacted]');
  text = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/**
 * Every JSON path at which two parsed JSON values differ, in dotted form
 * ("generationConfig.responseJsonSchema.properties.requests.items.required"). A differing
 * array is reported at the array's own path, not per element. Used to prove an experimental
 * request changes exactly one path.
 */
export function jsonDiffPaths(a: unknown, b: unknown, path = ''): string[] {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => {
      const next = path ? `${path}.${k}` : k;
      if (!(k in a) || !(k in b)) return [next];
      return jsonDiffPaths(a[k], b[k], next);
    });
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [path || '(root)'];
}
