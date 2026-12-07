export function terminalNotification(code, data) {
  if (typeof data !== 'string' || !data.trim() || data.length > 2048) return null;
  if (code === 9 && /^\d+;/.test(data)) return null; // ConEmu progress and control messages.
  if (code === 777 && !data.startsWith('notify;')) return null;
  const message = code === 777 ? data.slice('notify;'.length) : data;
  if (/permission|approv[ae]l|needs (?:your )?input|waiting for (?:your )?input/i.test(message)) return 'permission';
  if (/task (?:complete|finished|done)\b/i.test(message)) return 'complete';
  if (/turn (?:complete|finished)|reply ready|finished responding|idle_prompt/i.test(message)) return 'reply';
  return 'notice';
}
