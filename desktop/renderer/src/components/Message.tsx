import { lazy, memo, Suspense } from 'react';
import type { ChatMessage, Teammate, Routine, BackgroundTask } from '../../../shared/wire';
import { COMPACTION_LABEL } from '../../../shared/compaction.mjs';
import type { SubagentActivity } from '../../../shared/subagent-state.mjs';
import { activityFromReceipt } from '../../../shared/subagent-state.mjs';
import { formatAssistantMarkdown } from '../../../shared/assistant-markdown.mjs';
import { ToolCallCard } from './ToolCallCard';
import { SubagentCard } from './SubagentCard';
import { ThinkingPanel } from './ThinkingPanel';
import { CopyButton } from './CopyButton';
import { Icon } from './Icons';
import { isTaskNotice } from '../../../shared/background-task.mjs';
import { TaskCompletionCard } from './TaskCompletionCard';
import { JobCard } from './JobCard';
import { ScheduledTaskCard } from './ScheduledTaskCard';
import { TeammateAvatar } from './TeammateAvatar';

const MarkdownMessage = lazy(() => import('./MarkdownMessage').then(module => ({ default: module.MarkdownMessage })));

export function Message({ message, teammate, threadId, streaming, onOpenBrowserPlugins, jobs, onEditJob, subagents, onOpenSubagent, hideSubagents = false, tasks = [] }: { message: ChatMessage; teammate: Teammate; threadId: string; streaming: boolean; onOpenBrowserPlugins?: () => void; jobs?: Routine[]; onEditJob?: (id: string) => void; subagents?: Record<string, SubagentActivity>; onOpenSubagent?: (key: string) => void; hideSubagents?: boolean; tasks?: BackgroundTask[] }) {
  if (message.role === 'tool') {
    if (message.name === 'delegate_task') {
      // The side panel already owns the live run; the inline card returns as
      // its transcript anchor when the panel closes.
      if (hideSubagents) return null;
      const activity = subagents?.[message.callId] || activityFromReceipt(message.result);
      if (activity) {
        const key = activity.parentCallId || message.callId;
        return <SubagentCard activity={activity} onOpen={onOpenSubagent ? () => onOpenSubagent(key) : undefined} />;
      }
    }
    if (message.name === 'schedule' && !message.isError && onEditJob) {
      try { const receipt = JSON.parse(message.result); if (receipt.job?.id && receipt.job?.name) { const current = jobs?.find(job => job.id === receipt.job.id); return <ScheduledTaskCard job={current || receipt.job} removed={!current && receipt.action === 'remove'} onOpen={onEditJob} />; } } catch {}
    }
    return message.hidden ? null : <ToolCallCard message={message} threadId={threadId} onOpenBrowserPlugins={onOpenBrowserPlugins} task={tasks.find(task => task.parentCallId === message.callId)} />;
  }
  if (message.compacted) return <div className="message compacted-message">
    <div className="compacted-card" role="status" aria-live="polite">
      <span className="compacted-label"><Icon name="layers" size={13} />{COMPACTION_LABEL}</span>
      <div className="compacted-body">{message.content}</div>
    </div>
  </div>;
  if (message.role === 'user') {
    // Automatic completion notices are stored as user-role messages for the
    // model, but they are evidence, not something the user typed.
    if (message.automatic === true || isTaskNotice(message.content)) {
      const task = message.taskId ? tasks.find(item => item.taskId === message.taskId) : undefined;
      return <TaskCompletionCard task={task} legacy={!task} />;
    }
    return <div className="message user-message">
      <div className="user-bubble">
        {message.attachments?.length ? <div className="user-attachments">{message.attachments.map((file, index) => <span className="user-attachment" key={`${file.name}-${index}`}><Icon name="file" size={13} />{file.name}</span>)}</div> : null}
        {message.content}
      </div>
    </div>;
  }
  return <AssistantMessage message={message} teammate={teammate} threadId={threadId} streaming={streaming} />;
}

// Memoization keeps marker cleanup and Markdown work on only the active reply;
// completed replies above it retain their existing rendered component.
const AssistantMessage = memo(function AssistantMessage({ message, teammate, threadId, streaming }: {
  message: Exclude<ChatMessage, {role: 'tool'}>; teammate: Teammate; threadId: string; streaming: boolean;
}) {
  const thinking = Boolean(message.reasoning?.trim()) && streaming && !message.content;
  const displayedContent = formatAssistantMarkdown(message.content);
  return <div className="message assistant-message">
    <TeammateAvatar id={teammate.id} color={teammate.color} className="message-avatar" />
    <div className="assistant-content">
      <span className="assistant-name">{teammate.name}</span>
      {message.reasoning ? <ThinkingPanel reasoning={message.reasoning} streaming={thinking} /> : null}
      <div className="markdown-body">
        <Suspense fallback={<div className="markdown-fallback">{displayedContent}</div>}>
          <MarkdownMessage content={displayedContent} threadId={threadId} />
        </Suspense>
        {streaming && <span className="stream-caret" aria-hidden="true" />}
      </div>
      {message.job && <JobCard receipt={message.job} compact />}
      {!streaming && message.content && <div className="message-actions"><CopyButton text={displayedContent} /></div>}
    </div>
  </div>;
});
