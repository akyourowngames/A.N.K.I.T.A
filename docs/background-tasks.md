# Background tasks

Ankita can keep delegated work and long shell commands running after the turn
that started them ends, then resume the conversation when they finish.

## What counts as a background task

- **Sub-agent**: `delegate_task` in the desktop app defaults to background. The
  tool returns an ID immediately; the child keeps running across turns.
  Pass `background:false` only when the next step needs the result now. The CLI
  and automation keep blocking delegation, because no engine is there to resume
  a thread later.
- **Command**: a `run_command` job that outlives its tool call, or a foreground
  command stopped by the turn, is promoted to the background. It is never killed
  by the turn ending on the desktop.

## What happens when one finishes

1. The engine records a typed task (`subagent-<id>` / `<thread>:job:<n>`) with
   status, exit, duration, transcript path or job id, and a bounded output tail.
2. If the thread is idle, exactly one continuation turn starts. Its first
   message is an automatic notice, labelled
   `[Automatic task completion - not a user message]`, and the model is told to
   verify the work before claiming success and to continue the original task or
   report what remains.
3. If the thread is busy, the notice waits (like a scheduled-routine result) and
   is released once the turn ends.
4. A result the parent already consumed inside its own turn is not delivered
   again. Delivered task ids are stored in
   `sessions/teammate-<id>-task-deliveries.json`.
5. At most **3 consecutive** automatic continuations run per thread; then the
   completion waits visibly in the task list. Any user message resets the count.

Completion notices render as a system card, never as a user bubble.

## Stopping and limits

- **Stop** in the chat stops the current turn only. Background work keeps
  running; use the **tasks chip** in the chat header to stop one task or open
  it. A stopped task does not send a completion notice.
- Detached work also ends on its own timeout/token budget (sub-agents) or
  `timeout_ms` (commands), on teammate deletion, or on app quit.
- Quitting cancels every task and kills command process trees. Work does not
  survive a restart; records still marked `running` on boot become
  `interrupted`, and no continuation is started for them.

## What the card shows

A structured card appears when the task ends, before the follow-up turn: title,
command or sub-agent, status, duration, exit code, finished time, workspace
folder, the original prompt/command, any error, and a collapsible output tail
with copy. The raw JSON payload and internal policy text are never rendered. A
dismissed card does not reappear.

The automatic follow-up waits about a second so the card can be read. The
composer stays usable during that pause: typing queues the message, which is
sent after the update. If the user starts a turn in that window, it wins and the
completion waits for it.

Automatic notices are excluded from memory consolidation, journaling and recall;
they are evidence for the model, not facts about the user.

## Workspace and memory

File, command, Git and delegation tools require a chosen workspace folder in an
interactive chat. Without one they are not advertised and refuse with a clear
"choose a folder" message. Detached children inherit the workspace boundaries,
and a background turn no longer inherits the parent's finished assistant-task
checkpoint, so its tools keep working after the parent turn ends.

Permission modes apply here too: Ask asks, Auto runs workspace edits and safe
workspace commands, and Full access is opt-in. A detached child never silently
inherits Full access.

## Approvals

A background child that asks for approval keeps that prompt after the parent
turn ends. It is answered normally and disappears when the task finishes or is
stopped (the engine then denies anything still pending); an unanswered detached
prompt is denied after one hour. Ordinary approvals are still denied when their
turn ends.

## Known limits

- Children already cannot use browser, MCP, scheduled-work or credential tools,
  so detached work is local file/shell work.
- A worker holds the shared workspace lock while it runs; a user turn that needs
  to write waits behind it. The lock is never bypassed.
- Auto-continuation uses model tokens; the cap and the visible waiting task are
  the guard rails.
- The task list shows status and exit; inline per-tool progress for a command
  still comes from the existing tool card.
