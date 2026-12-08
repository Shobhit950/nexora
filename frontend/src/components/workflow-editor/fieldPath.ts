const property = '[A-Za-z_][A-Za-z0-9_-]*';
const index = '\\[(?:0|[1-9][0-9]{0,9})\\]';
const pathPattern = new RegExp('^(?:' + property + '|' + index + ')(?:\\.' + property + '|' + index + ')*$');
const segmentPattern = new RegExp(property + '|' + index, 'g');

export function parseEditorFieldPath(path: string) {
  if (path === '$') return [];
  if (path.length > 256 || /[\r\n\u2028\u2029]/u.test(path) || !pathPattern.test(path)) return;
  const segments = path.match(segmentPattern) ?? [];
  if (segments.length <= 24 && segments.every(segment => segment.startsWith('[')
    ? Number(segment.slice(1, -1)) <= 4_294_967_294
    : !['__proto__', 'prototype', 'constructor'].includes(segment))) return segments;
}
