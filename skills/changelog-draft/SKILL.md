---
name: changelog-draft
description: Draft a changelog entry from recent git history in the style of the repo's existing changelog file. Use when asked to draft, start, or update a changelog entry without cutting a release.
suggested-tools: find_tools, glob, read_file, git, edit_file
---
# Changelog Draft

1. If `git` is not available yet, call `find_tools({"query":"git"})`.
2. Locate the changelog before reading anything: `glob({"pattern":"**/CHANGELOG*","exclude":"**/node_modules/**","max_results":10})`. Read only the single changelog file it returns (prefer a top-level one if several match) with `read_file`. If it returns nothing, stop and say no changelog was found. Do not create a new changelog file unless the user explicitly asks.
3. From that file, note the style to mirror: heading shape, section names, and bullet shape of the newest entry actually read. Also note the newest unreleased or released heading, so the draft range and placement match what is already there.
4. Pick the range the user asked for. If they gave a commit count, use it as the `limit`. Otherwise call `git({"action":"log","limit":30})`. Do not assume a release tag exists; only pass a `ref` if the user named one or the changelog you read names one.
5. If a commit subject is unclear, inspect that one commit with `git({"action":"show","ref":"<hash from the log>"})`. Never describe a change that is not in the log or a show output.
6. Group the changes under the sections the existing file already uses. Drop merge commits and pure internal noise, and list what you dropped after the draft so nothing vanishes silently.
7. Present one draft entry in your reply, sized to sit under the newest unreleased heading if that heading exists, otherwise matched to the newest released heading style with a note on where it should go. Only save it into the changelog with `edit_file` if the user explicitly asked you to write it into the file.
8. Stop after that one draft. State the range covered (commit count and the newest and oldest commit subjects used). Do not commit, tag, or publish a release.
