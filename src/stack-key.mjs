// Escape delimiters so names from JSON profiles survive the folded map representation.
export function appendFrame(key, frame) {
  const encoded = frame.replace(/[\\;]/g, '\\$&');
  return key ? `${key};${encoded}` : encoded;
}

export function encodeStack(frames) {
  return frames.map((frame) => frame.replace(/[\\;]/g, '\\$&')).join(';');
}

export function decodeStack(key) {
  if (!key.includes('\\')) {
    return key.split(';');
  }
  const frames = [];
  let start = 0;
  for (const match of key.matchAll(/\\[\\;]|;/g)) {
    if (match[0] === ';') {
      frames.push(key.slice(start, match.index));
      start = match.index + 1;
    }
  }
  frames.push(key.slice(start));
  return frames.map((frame) => frame.replace(/\\([\\;])/g, '$1'));
}
