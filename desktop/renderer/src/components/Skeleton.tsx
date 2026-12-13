import type { CSSProperties, ReactNode } from 'react';
import './skeleton.css';

// Loading placeholders reuse the real layout classes (.plugin-row, .today-stat,
// .teammate-row ...) so their geometry cannot drift from the shipped UI.

export function SkeletonBlock({ width, height, radius, className = '' }: { width?: string; height?: string; radius?: string; className?: string }) {
  const style: CSSProperties = {};
  if (width) style.width = width;
  if (height) style.height = height;
  if (radius) style.borderRadius = radius;
  return <span aria-hidden="true" className={`skeleton ${className}`} style={style} />;
}

export function SkeletonStatus({ label = 'Loading', className = '', children }: { label?: string; className?: string; children: ReactNode }) {
  return <div className={`skeleton-status ${className}`} role="status" aria-busy="true">
    <span className="skeleton-sr">{label}</span>
    {children}
  </div>;
}

export function PluginRowSkeleton() {
  return <div className="plugin-row" aria-hidden="true">
    <span className="sk-plugin-row-main">
      <span className="skeleton sk-logo" />
      <span className="sk-copy"><span className="skeleton sk-line sk-line-title" /><span className="skeleton sk-line sk-line-sub" /></span>
    </span>
    <span className="skeleton sk-action" />
  </div>;
}

/** Rows shaped like .plugin-row; also fits skills and browser rows. */
export function PluginGridSkeleton({ label = 'Loading apps', rows = 6 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div className="plugins-section" aria-hidden="true">
      <div className="sk-section-head"><span className="skeleton sk-head-title" /><span className="skeleton sk-head-meta" /></div>
      <div className="plugin-grid">{Array.from({ length: rows }, (_, index) => <PluginRowSkeleton key={index} />)}</div>
    </div>
  </SkeletonStatus>;
}

export function McpGridSkeleton({ label = 'Loading servers', rows = 3 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div className="sk-section-head"><span className="skeleton sk-head-title" /><span className="skeleton sk-head-meta" /></div>
    <div className="mcp-grid" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <div className="mcp-card" key={index}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span className="skeleton sk-avatar" style={{ flexBasis: '34px', width: '34px', height: '34px' }} />
          <span className="sk-copy"><span className="skeleton sk-line sk-line-title" /><span className="skeleton sk-line sk-line-sub" /></span>
        </div>
        <span className="skeleton sk-line sk-line-sub" style={{ marginTop: '16px' }} />
        <span className="skeleton sk-block-card" />
      </div>)}
    </div>
  </SkeletonStatus>;
}

export function ComputerUseSkeleton({ label = 'Checking your computer' }: { label?: string }) {
  return <SkeletonStatus label={label}>
    <div className="sk-section-head"><span className="skeleton sk-head-title" /><span className="skeleton sk-head-meta" /></div>
    <div className="sk-computer-card" aria-hidden="true">
      <span className="skeleton sk-logo" style={{ flexBasis: '44px', width: '44px', height: '44px', borderRadius: '12px' }} />
      <span className="sk-copy"><span className="skeleton sk-line sk-line-title" /><span className="skeleton sk-line sk-line-sub" /><span className="skeleton sk-line" style={{ width: '48%' }} /></span>
    </div>
  </SkeletonStatus>;
}

export function TodaySkeleton() {
  return <SkeletonStatus label="Loading your day">
    <section className="today-overview-bento" aria-hidden="true">
      <div className="today-brief sk-today-brief">
        <div className="sk-copy">
          <span className="skeleton sk-line" style={{ width: '38%', height: '13px' }} />
          <span className="skeleton sk-line" style={{ width: '72%', height: '11px' }} />
        </div>
        <div className="sk-today-actions"><span className="skeleton sk-button" /><span className="skeleton sk-button" /></div>
      </div>
      <div className="today-stats">
        {Array.from({ length: 4 }, (_, index) => <div className="today-stat" key={index}>
          <span className="skeleton sk-stat-row" />
          <span className="skeleton sk-stat-value" />
          <span className="skeleton sk-stat-note" />
        </div>)}
      </div>
    </section>
    <div className="today-split-section" aria-hidden="true">
      {Array.from({ length: 2 }, (_, column) => <section className="today-split-column" key={column}>
        <div className="today-section-heading"><span className="skeleton sk-head-title" /></div>
        <div className="today-task-grid">
          {Array.from({ length: 2 }, (_, index) => <div className="today-task-card" key={index}>
            <div className="sk-task-meta"><span className="skeleton sk-task-owner" /><span className="skeleton sk-task-status" /></div>
            <span className="skeleton sk-task-line" />
            <span className="skeleton sk-task-line" style={{ width: '64%' }} />
            <div className="sk-task-actions"><span className="skeleton sk-task-button" /></div>
          </div>)}
        </div>
      </section>)}
    </div>
  </SkeletonStatus>;
}

export function MemoryCardSkeleton() {
  return <div className="today-memory-card" aria-hidden="true">
    <div className="sk-memory-kinds"><span className="skeleton sk-pill" /></div>
    <span className="skeleton sk-line sk-memory-line" />
    <span className="skeleton sk-line sk-memory-line" style={{ width: '68%' }} />
    <span className="skeleton sk-line sk-memory-foot" style={{ marginTop: '8px' }} />
  </div>;
}

export function MemoryCardsSkeleton({ label = 'Loading saved memories', rows = 6 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div className="today-memories" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <MemoryCardSkeleton key={index} />)}
    </div>
  </SkeletonStatus>;
}

export function SidebarRosterSkeleton({ label = 'Loading conversations', rows = 4 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div className="teammate-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <div className="teammate-row" key={index}>
        <span className="skeleton sk-avatar" />
        <span className="sk-teammate-copy">
          <span className="skeleton sk-teammate-name" />
          <span className="skeleton sk-teammate-preview" />
        </span>
      </div>)}
    </div>
  </SkeletonStatus>;
}

export function ProjectsSkeleton({ label = 'Loading projects', rows = 3 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div className="projects-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <div className="sk-project-row" key={index}>
        <span className="skeleton sk-project-mark" />
        <span className="sk-copy"><span className="skeleton sk-line sk-line-title" /><span className="skeleton sk-line sk-line-sub" /></span>
      </div>)}
    </div>
  </SkeletonStatus>;
}

export function ThreadSkeleton({ label = 'Loading conversation' }: { label?: string }) {
  return <SkeletonStatus label={label} className="sk-thread-wrap">
    <div className="sk-thread" aria-hidden="true">
      <div className="sk-bubble assistant"><span className="skeleton sk-bubble-line" /><span className="skeleton sk-bubble-line short" /></div>
      <div className="sk-bubble user"><span className="skeleton sk-bubble-line" /><span className="skeleton sk-bubble-line short" /></div>
      <div className="sk-bubble assistant"><span className="skeleton sk-bubble-line" style={{ width: '88%' }} /><span className="skeleton sk-bubble-line" /><span className="skeleton sk-bubble-line short" /></div>
      <span className="skeleton sk-tool-card" />
    </div>
  </SkeletonStatus>;
}

export function SettingsRowsSkeleton({ label = 'Loading settings', rows = 2 }: { label?: string; rows?: number }) {
  return <SkeletonStatus label={label}>
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <div className="sk-settings-row" key={index}>
        <span className="sk-settings-copy">
          <span className="skeleton sk-settings-label" />
          <span className="skeleton sk-settings-hint" />
        </span>
        <span className="skeleton sk-toggle" />
      </div>)}
    </div>
  </SkeletonStatus>;
}
