// Rollup manual chunking for the renderer: shared framework and the markdown
// stack become cacheable chunks; everything else from node_modules is vendor.
const NODE_MODULES = 'node_modules';
const REACT_GROUP = /node_modules\/(react|react-dom|scheduler)\//;
// Package-name prefixes: matching `-` after the prefix also catches family
// packages such as micromark-util-character and mdast-util-*.
const MARKDOWN_GROUP = /node_modules\/(?:react-markdown|remark|micromark|mdast|hast|unified|unist|vfile|property-information|character-entities|decode-named-character-reference|stringify-entities|parse-entities|trim-lines|space-separated-tokens|comma-separated-tokens|html-url-attributes|style-to-js|style-to-object|inline-style-parser|devlop|bail|trough|is-plain-obj|zwitch|longest-streak|ccount|markdown-table|escape-string-regexp|extend)(?:-|\/)/;

export function chunkFor(id: string): string | undefined {
  if (!id.includes(NODE_MODULES)) return undefined;
  const normalized = id.replaceAll('\\', '/');
  if (REACT_GROUP.test(normalized)) return 'react';
  if (MARKDOWN_GROUP.test(normalized)) return 'markdown';
  return 'vendor';
}
