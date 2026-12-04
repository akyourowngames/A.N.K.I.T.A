export const TASK_TURN_SOURCE: 'task';
export const BACKGROUND_TASK_ACTIONS: Readonly<{ list: string; stop: string }>;
export const TASK_COMPLETION_LABEL: string;
export const TASK_TAIL_CHARS: number;
export const TASK_CONTINUATION_MAX: number;
export const TASK_DELIVERY_KEEP: number;
export const TASK_RETENTION: number;
export const TASK_RESUME_DELAY_MS: number;
export const TASK_APPROVAL_TIMEOUT_MS: number;
export const TASK_CONTINUATION_POLICY: string;
export function isFinalTaskStatus(status: string): boolean;
export function isTaskNotice(text: string): boolean;
export function taskNotice(task: {
  kind: string; label: string; status: string; exit?: number | null; durationMs?: number | null;
  transcript?: string | null; jobId?: string | null; tail?: string;
}): string;
