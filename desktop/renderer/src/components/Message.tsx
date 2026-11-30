import { memo, useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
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
import { TASK_COMPLETION_LABEL, isTaskNotice } from '../../../shared/background-task.mjs';
import { JobCard } from './JobCard';
import { ScheduledTaskCard } from './ScheduledTaskCard';
import { TeammateAvatar } from './TeammateAvatar';

function localWorkspaceImage(src: string): string | null {
  let value = src;
  if (/^https?:|^data:/i.test(value)) return null;
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      value = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(value)) value = value.slice(1);
    } catch { return null; }
  } else {
    try { value = decodeURIComponent(value); } catch {}
  }
  return /(?:^|[\\/])(?:generated-images|downloaded-images)[\\/]/i.test(value) ? value : null;
}

function normalizeWorkspaceImageMarkdown(markdown: string) {
  // Windows paths commonly contain spaces, which Markdown otherwise treats as
  // the end of an image URL. Keep the complete workspace path and encode those
  // spaces before ReactMarkdown parses the destination.
  return markdown.replace(/!\[([^\]]*)\]\(([^)\r\n]+)\)/g, (whole, alt: string, destination: string) => {
    const pathMatch = destination.match(/(?:file:\/\/\/)?[a-z]:[\\/].*?(?:generated-images|downloaded-images)[\\/].*?\.(?:png|jpe?g|webp)(?:\?[^\s]*)?/i)
      || destination.match(/(?:^|<)?((?:\.\.?[\\/])?(?:generated-images|downloaded-images)[\\/].*?\.(?:png|jpe?g|webp)(?:\?[^\s]*)?)/i);
    const local = pathMatch?.[1] || (pathMatch && pathMatch[0]);
    if (!local) return whole;
    const encoded = encodeURI(local.trim()).replace(/#/g, '%23');
    return `![${alt}](<${encoded}>)`;
  });
}

function WorkspaceImage({ src, alt, threadId }: { src?: string; alt?: string; threadId: string }) {
  const [dataUrl, setDataUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const localPath = src ? localWorkspaceImage(src) : null;
  useEffect(() => {
    setDataUrl('');
    setFailed(false);
    if (!localPath) return;
    let active = true;
    void window.ankita.invoke<{ dataUrl: string }>('readGeneratedImage', { id: threadId, path: localPath })
      .then(result => { if (active) setDataUrl(result.dataUrl); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [localPath, threadId, src]);

  if (!src) return null;
  if (localPath) {
    if (failed) return <span className="markdown-image-unavailable">Image unavailable in this workspace: {alt || 'image'}</span>;
    if (!dataUrl) return <span className="markdown-image-loading">Loading image…</span>;
    return <img className="markdown-workspace-image" src={dataUrl} alt={alt || 'Workspace image'} loading="lazy" />;
  }
  if (failed) return <span className="markdown-image-unavailable">
    Image could not be loaded{alt ? `: ${alt}` : ''}.
    {/^https?:/i.test(src) && <> <a href={src} onClick={event => { event.preventDefault(); void window.ankita.openExternal(src); }}>Open image</a></>}
  </span>;
  return <img src={defaultUrlTransform(src)} alt={alt || ''} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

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
    if (isTaskNotice(message.content)) return <div className="message task-message">
      <div className="task-message-card" role="status">
        <span className="task-message-label"><Icon name="pulse" size={13} />Background task finished</span>
        <div className="task-message-body">{message.content.slice(TASK_COMPLETION_LABEL.length).trim()}</div>
      </div>
    </div>;
    return <div className="message user-message">
      {message.attachments?.length ? <div className="user-attachments">{message.attachments.map((file, index) => <span className="user-attachment" key={`${file.name}-${index}`}><Icon name="file" size={13} />{file.name}</span>)}</div> : null}
      {message.content}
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
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          a: ({ href, children }) => <a href={href} onClick={event => { event.preventDefault(); if (href) void window.ankita.openExternal(href); }}>{children}</a>,
          img: ({ src, alt }) => <WorkspaceImage src={src} alt={alt} threadId={threadId} />,
        }} urlTransform={url => {
          // Preserve local image paths so WorkspaceImage can request them over
          // the constrained main-process IPC instead of the renderer trying to
          // load a file:// URL (which Electron correctly blocks).
          if (/^file:/i.test(url) || /^[a-z]:[\\/]/i.test(url) || /(?:^|[\\/])(?:generated-images|downloaded-images)[\\/]/i.test(url) || /^data:image\/(?:png|jpeg|webp);base64,/i.test(url)) return url;
          return defaultUrlTransform(url);
        }}>{normalizeWorkspaceImageMarkdown(displayedContent)}</ReactMarkdown>{streaming && <span className="stream-caret" aria-hidden="true" />}
      </div>
      {message.job && <JobCard receipt={message.job} compact />}
      {!streaming && message.content && <div className="message-actions"><CopyButton text={displayedContent} /></div>}
    </div>
  </div>;
});
