---
name: inbox-zero
description: Triage unread GitHub notifications into review, assigned, mention, CI, and invitation buckets with a next action for each. Use when asked to clear, sweep, or triage my GitHub inbox.
suggested-tools: find_tools, github_notifications
---
# Inbox Zero

1. If `github_notifications` is not available yet, call `find_tools({"query":"my github notifications"})`.
2. Make one call: `github_notifications({"limit":30})`. That reads unread notifications and includes repository invitations by default. Only if the user explicitly asked to include already-read items, pass `{"all":true,"limit":30}` instead.
3. The tool already groups items into review requested, assigned, mentions, CI activity, and other, plus repository invitations. Present them in that priority order. For each item, give the type, title, repository, and reason exactly as returned, then one concrete proposed next step (review it, reply, check the CI result, decide on the invitation).
4. Do not invent links, pull request numbers, or diff contents. This tool returns titles and repositories only, no URLs, so never present a guessed URL as the item's link.
5. If the tool returns an error (for example, no usable GitHub token), report that exact message and stop. Do not retry more than once, and do not claim the inbox was checked.
6. Stop after the triage list for that one call. This tool is read-only: it cannot mark notifications read, accept invitations, or submit reviews, so never claim the GitHub inbox itself is cleared. Say instead how many items were triaged and how many need action, then ask which item the user wants to act on first.
