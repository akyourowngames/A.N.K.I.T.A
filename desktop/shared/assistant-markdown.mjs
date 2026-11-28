const PROVIDER_MARKER_START = '';
const PROVIDER_MARKER_SEPARATOR = '';
const PROVIDER_MARKER_END = '';
const PROVIDER_MARKERS = Object.freeze({ imageGroup: 'image_group', citation: 'cite', link: 'url' });
const IMAGE_GROUP_NOTICE = 'Image preview unavailable: the reply included no image link.';

function structuredBlockEnd(value, start) {
  const stack = [];
  let quoted = false;
  let escaped = false;
  for (let at = start; at < value.length; at++) {
    const char = value[at];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === '[' || char === '{') stack.push(char === '[' ? ']' : '}');
    else if (char === ']' || char === '}') {
      if (stack.pop() !== char) return -1;
      if (!stack.length) return at + 1;
    }
  }
  return -1;
}

function stripProviderMarkers(line) {
  let output = '';
  let inlineCodeTicks = 0;
  for (let at = 0; at < line.length;) {
    if (line[at] === '`') {
      let end = at + 1;
      while (line[end] === '`') end++;
      const count = end - at;
      inlineCodeTicks = inlineCodeTicks === 0 ? count : inlineCodeTicks === count ? 0 : inlineCodeTicks;
      output += line.slice(at, end);
      at = end;
      continue;
    }
    if (!inlineCodeTicks && line.startsWith(PROVIDER_MARKER_START, at)) {
      const typeStart = at + PROVIDER_MARKER_START.length;
      const payloadStart = line.indexOf(PROVIDER_MARKER_SEPARATOR, typeStart);
      const type = payloadStart < 0 ? '' : line.slice(typeStart, payloadStart);
      if (payloadStart < 0 && Object.values(PROVIDER_MARKERS).some(marker => marker.startsWith(line.slice(typeStart)))) {
        output = output.replace(/[ \t]+$/, ''); at = line.length; continue;
      }
      if (Object.values(PROVIDER_MARKERS).includes(type)) {
        const end = line.indexOf(PROVIDER_MARKER_END, payloadStart + PROVIDER_MARKER_SEPARATOR.length);
        if (end < 0) { output = output.replace(/[ \t]+$/, ''); at = line.length; continue; } // Do not flash incomplete provider metadata while the answer streams.
        if (type === PROVIDER_MARKERS.imageGroup) output += IMAGE_GROUP_NOTICE;
        else if (type === PROVIDER_MARKERS.link) {
          const titleStart = payloadStart + PROVIDER_MARKER_SEPARATOR.length;
          const referenceStart = line.indexOf(PROVIDER_MARKER_SEPARATOR, titleStart);
          output += line.slice(titleStart, referenceStart < 0 || referenceStart > end ? end : referenceStart).trim();
        }
        at = end + PROVIDER_MARKER_END.length;
        continue;
      }
    }
    if (!inlineCodeTicks && line.startsWith(PROVIDER_MARKERS.imageGroup, at) &&
        (at === 0 || !/[\w]/.test(line[at - 1]))) {
      let blockStart = at + PROVIDER_MARKERS.imageGroup.length;
      while (/\s/.test(line[blockStart] || '') && blockStart < line.length) blockStart++;
      if (line[blockStart] === '[' || line[blockStart] === '{') {
        const end = structuredBlockEnd(line, blockStart);
        if (end > 0) {
          output += IMAGE_GROUP_NOTICE;
          at = end;
          continue;
        }
      }
    }
    output += line[at++];
  }
  return output;
}

export function formatAssistantMarkdown(value) {
  let markdown = String(value ?? '');
  const wrapped = /^\s*```(?:md|markdown)\s*\n([\s\S]*)\n```\s*$/i.exec(markdown);
  if (wrapped) markdown = wrapped[1];

  const lines = markdown.split(/\r?\n/);
  const output = [];
  let fence = null;
  for (let i = 0; i < lines.length;) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (marker) {
      const char = marker[1][0];
      if (!fence) fence = { char, width: marker[1].length };
      else if (fence.char === char && marker[1].length >= fence.width) fence = null;
      output.push(lines[i++]);
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(lines[i])) {
      output.push(lines[i++]);
      continue;
    }

    lines[i] = stripProviderMarkers(lines[i]);

    const label = /^([A-Z][^:!?]{2,70}):$/.exec(lines[i].trim());
    if (label && (i === 0 || !lines[i - 1].trim())) {
      output.push(`### ${label[1]}`);
      if (lines[i + 1]?.trim()) output.push('');
      i++;
      continue;
    }
    if (/^ {0,3}[•●◦]\s+/.test(lines[i])) {
      output.push(lines[i++].replace(/^([ ]{0,3})[•●◦]\s+/, '$1- '));
      continue;
    }
    if (!lines[i].includes('\t')) {
      output.push(lines[i++]);
      continue;
    }

    const rows = [];
    while (i + rows.length < lines.length && lines[i + rows.length].includes('\t') && !/^(?: {4}|\t)/.test(lines[i + rows.length])) {
      rows.push(lines[i + rows.length].split('\t').map(cell => cell.trim()));
    }
    const columns = rows[0]?.length || 0;
    if (rows.length >= 2 && columns >= 2 && columns <= 6 && rows.every(row => row.length === columns)) {
      const row = cells => `| ${cells.map(cell => cell.replace(/\|/g, '\\|')).join(' | ')} |`;
      output.push(row(rows[0]), row(Array(columns).fill('---')), ...rows.slice(1).map(row));
    } else {
      output.push(...lines.slice(i, i + rows.length));
    }
    i += rows.length;
  }
  return output.join('\n');
}
