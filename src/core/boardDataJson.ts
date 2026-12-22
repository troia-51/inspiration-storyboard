export function checkJsonNumber(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    throw new Error('Unsafe JSON number.');
  }
  return value;
}

// JSON.parse checks the grammar but discards repeated keys and rounds large
// integers. Check those tokens while their original spelling is still available.
export function parseBoardDataJson(source: string): unknown {
  const token = /[ \t\n\r]+|[{}[\],:]|true|false|null|"(?:[^\x00-\x1f"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const objects: Set<string>[] = [];
  let previous = '';
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match) throw new Error('Invalid JSON token.');
    const value = match[0];
    if (value === '{') objects.push(new Set());
    else if (value === '}') objects.pop();
    else if (value === ':') {
      const keys = objects.at(-1);
      if (!keys || previous[0] !== '"') throw new Error('Invalid JSON key.');
      const key = previous.includes('\\') ? JSON.parse(previous) : previous.slice(1, -1);
      if (keys.has(key)) throw new Error('Duplicate JSON key.');
      keys.add(key);
    } else if (/^[-\d]/.test(value)) {
      checkJsonNumber('', Number(value));
    }
    if (!/^\s/.test(value)) previous = value;
  }
  return JSON.parse(source);
}
