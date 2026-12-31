import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const readme = new URL('../README.md', import.meta.url);
const start = '<!-- contributors:start -->';
const end = '<!-- contributors:end -->';
const tools = new Set(['claude', 'copilot']); // Separately credited outside the people list.
const github = 'https://github.com';
const avatar = 'https://avatars.githubusercontent.com/u/';
const size = 32; // CSS pixels. Request double resolution for high-density screens.

export function addContributors(source, accounts) {
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (from < 0 || to <= from || from !== source.lastIndexOf(start) || to !== source.lastIndexOf(end)) {
    throw new Error('Expected one contributor section in README.md');
  }
  const section = source.slice(from, to);
  const ids = new Set([...section.matchAll(/avatars\.githubusercontent\.com\/u\/(\d+)/g)].map(m => m[1]));
  const rows = [];
  for (const { id, login, type } of accounts) {
    if (type !== 'User' || !Number.isSafeInteger(id) || id <= 0 || typeof login !== 'string'
        || !/^[a-z\d-]+$/i.test(login) || tools.has(login.toLowerCase()) || ids.has(String(id))) continue;
    ids.add(String(id));
    rows.push(`- [<img src="${avatar}${id}?s=${size * 2}" width="${size}" height="${size}" alt="" /> **@${login}**](${github}/${login})`);
  }
  if (!rows.length) return source;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  return source.slice(0, to).trimEnd() + newline + rows.join(newline) + newline + newline + source.slice(to);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // gh resolves the current repository. PR authors can be missing from commit statistics.
  const accounts = (endpoint, select) => {
    const output = execFileSync('gh', ['api', '--paginate', 'repos/{owner}/{repo}/' + endpoint,
      '--jq', '[' + select + ' | {id, login, type}] | @json'], { encoding: 'utf8' });
    return output.split(/\r?\n/).filter(Boolean).flatMap(line => JSON.parse(line));
  };
  const authors = accounts('pulls?state=closed&per_page=100', '.[] | select(.merged_at and .user) | .user');
  const current = readFileSync(readme, 'utf8');
  const updated = addContributors(current, [...authors, ...accounts('contributors?per_page=100', '.[]')]);
  if (updated !== current) writeFileSync(readme, updated);
}
