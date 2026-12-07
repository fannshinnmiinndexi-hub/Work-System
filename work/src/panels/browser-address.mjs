// The address bar never sends unrecognized text to a search service.
export function normalizeUrl(input) {
  const text = input.trim();
  if (!text) return 'about:blank';
  if (/^[a-z]:[\\/]/i.test(text) || text.startsWith('/')) {
    return 'file:///' + text.replace(/\\/g, '/').replace(/^\/+/, '');
  }
  const local = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i;
  const domain = /^(?:[\p{L}\p{N}-]+\.)+(?:\p{L}{2,}|xn--[a-z\d-]+)(?::\d+)?(?:[/?#]|$)/iu;
  const candidate = /^(?:https?|file|about|data):/i.test(text) ? text
    : /\s/.test(text) ? null
    : local.test(text) ? 'http://' + text
    : domain.test(text) ? 'https://' + text : null;
  if (!candidate) return null;
  try { return new URL(candidate).href; } catch { return null; }
}
