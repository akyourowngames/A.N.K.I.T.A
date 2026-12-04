import { useState } from 'react';
import type { BackgroundTask } from '../../../shared/wire';
import { Icon } from './Icons';
import { CopyButton } from './CopyButton';
import { formatDuration } from '../lib/format';

const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed', failed: 'Failed', cancelled: 'Stopped', timeout: 'Timed out',
  budget_exceeded: 'Budget reached', interrupted: 'Interrupted', rejected: 'Rejected', running: 'Running',
};
const BAD_STATUS = new Set(['failed', 'timeout', 'budget_exceeded', 'interrupted', 'rejected']);

function clock(value?: number | null) {
  return value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}
function folderName(value?: string | null) {
  return value ? value.split(/[\\/]/).filter(Boolean).at(-1) || value : '';
}

export function TaskCompletionCard({ task, legacy = false }: { task?: BackgroundTask; legacy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  if (!task) return <div className="message task-message"><div className="task-completion-card">
    <span className="task-completion-kicker"><Icon name="pulse" size={13} />Background task finished</span>
    <p className="task-completion-prompt">Details are in the task list and Work review.</p>
    {legacy && <div className="task-completion-actions"><button type="button" onClick={() => setDismissed(true)}>Dismiss</button></div>}
  </div></div>;
  const bad = BAD_STATUS.has(task.status) || Boolean(task.error);
  const duration = task.durationMs ?? (task.endedAt ? task.endedAt - task.startedAt : null);
  const status = STATUS_LABEL[task.status] || task.status;
  const title = task.label || (task.kind === 'command' ? 'Command' : 'Sub-agent');
  return <div className="message task-message"><div className={`task-completion-card ${bad ? 'failed' : ''}`} role="status">
    <div className="task-completion-head">
      <span className={`task-completion-glyph ${bad ? 'failed' : ''}`}><Icon name={bad ? 'alert' : 'check'} size={14} /></span>
      <div className="task-completion-copy">
        <strong title={title}>{title}</strong>
        <span>{task.kind === 'command' ? 'Command' : 'Sub-agent'}{duration != null ? ` · ${formatDuration(duration)}` : ''}{task.exit != null ? ` · exit ${task.exit}` : ''}</span>
      </div>
      <span className={`task-completion-state ${bad ? 'failed' : ''}`}>{status}</span>
    </div>
    {task.prompt && task.prompt !== title && <p className="task-completion-prompt" title={task.prompt}>{task.prompt}</p>}
    {task.error && <p className="task-completion-error">{task.error}</p>}
    <div className="task-completion-meta">
      {!!folderName(task.workspacePath) && <span title={task.workspacePath || ''}><Icon name="folder" size={11} />{folderName(task.workspacePath)}</span>}
      {!!clock(task.endedAt) && <span>Finished {clock(task.endedAt)}</span>}
    </div>
    {!!task.tail && <div className={`task-completion-output ${open ? 'open' : ''}`}>
      <div className="task-completion-toggle-row">
        <button type="button" className="task-completion-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={12} />Output
        </button>
        <CopyButton text={task.tail} compact />
      </div>
      {open && <pre>{task.tail}</pre>}
    </div>}
    <div className="task-completion-actions"><button type="button" onClick={() => setDismissed(true)}>Dismiss</button></div>
  </div></div>;
}
