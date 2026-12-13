---
name: meeting-prep
description: Prepare for a meeting using a connected calendar via Composio plus web search on attendees or organisations. Use when asked to prep, brief, or get ready for a meeting.
suggested-tools: find_tools, composio, web_search, web_fetch
---
# Meeting Prep

1. If `composio` is not available yet, call `find_tools({"query":"calendar"})` to load the connectors group. Then call `composio({"action":"status"})`.
2. If status says connected apps are not configured or unavailable, stop. Report that exactly, and tell the user a calendar app must be connected first. Do not invent a calendar tool name to fill the gap.
3. If no calendar service is connected, call `composio({"action":"search","query":"calendar"})` once, report the matching app slug it returns, and stop to ask the user before connecting anything: connecting a calendar app needs the user's approval. Never call the connect action on your own initiative.
4. If a calendar service is connected but no Composio calendar read tool is loaded in this session, call `composio({"action":"reload"})` once. Calendar reads run through the loaded `mcp__composio__` tools, not through `composio` itself, which only manages connections. Use only the exact tool names and schemas already loaded, and call the read tool that lists or searches events. If none loads after the reload, stop and say so.
5. Get the one meeting the user named, or the next upcoming one if they said "my next meeting". Take title, time, attendees, and agenda or description links only from the event actually returned. Do not fill in missing fields from memory or guesswork.
6. For attendees and organisations who are public, run at most one `web_search` per attendee, capped at three searches total: query is the name plus organisation plus the meeting topic taken from the event title or description. Skip private individuals and note that they were deliberately not searched. Use `web_fetch` only on a relevant result whose snippet is too thin to brief from.
7. Write a short brief: purpose, agenda items from the event, who is attending with any sourced web context (name the source for each claim), open questions, and what to prepare. Mark anything unverified as unverified.
8. Stop after the brief for that one meeting. Do not create or edit events, and do not send invites or messages to attendees.
