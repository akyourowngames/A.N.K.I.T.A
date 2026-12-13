import * as createDir from "./filesystem/create-dir.mjs";
import * as webSearch from "./web/web-search.mjs";
import * as webFetch from "./web/web-fetch.mjs";
import * as scrape from "./web/scrape.mjs";
import * as project from "./project/project.mjs";
import * as projectMemory from "./project/project-memory.mjs";
import * as schedule from "./automation/schedule.mjs";
import * as watch from "./automation/watch.mjs";
import * as githubNotifications from "./github/github-notifications.mjs";
import * as mcpManage from "./mcp/mcp-manage.mjs";
import * as composio from "./connectors/composio.mjs";
import * as remember from "./personal/remember.mjs";
import * as recall from "./personal/recall.mjs";
import * as skill from './skills/skill.mjs';
import * as skillManage from './skills/skill-manage.mjs';
import { SKILL_MANAGER_CATEGORY, SKILL_MANAGER_TOOL } from '../src/skills/manager.mjs';
import * as delegateTask from './delegate-task.mjs';
import * as subagentControl from './subagent-control.mjs';
import * as git from './git/git.mjs';
import * as portStatus from './process/port-status.mjs';
import * as killProcess from './process/kill-process.mjs';
import * as openApp from './apps/open-app.mjs';
import * as callPhone from './calls/call-phone.mjs';
import * as imageGenerate from './images/image-generate.mjs';
import * as unsplashSearch from './images/unsplash-search.mjs';
import * as pixabaySearch from './images/pixabay-search.mjs';
import * as imageDownload from './images/image-download.mjs';
import * as browser from './browser/browser.mjs';
import * as phone from './phone/phone.mjs';

/**
 * Grouped tools: most schemas are deferred so discovery loads a whole family.
 * Compact personal tools are always on, avoiding discovery for everyday memory.
 *
 * This lives apart from index.mjs on purpose: find_tools.mjs needs the
 * categories, and index.mjs needs find_tools, so putting both in one file
 * creates a cycle where a half-initialised namespace gets read.
 *
 * Keywords are matched with plain substring checks - no embeddings, no index.
 */
export const CATEGORIES = [
  {
    id: 'git', summary: 'Git working tree, diffs, history, branches, staging, commits and stash',
    keywords: ['git', 'commit', 'checkout', 'stage', 'unstage', 'stash', 'branch', 'blame', 'version control'],
    tools: [git],
  },
  {
    id: 'process', summary: 'find port owners and terminate an approved process or port listener',
    keywords: ['port', 'process', 'pid', 'address in use', 'eaddrinuse', 'kill', 'listener', 'taskkill'],
    tools: [portStatus, killProcess],
  },
  {
    id: 'apps', summary: 'open an installed desktop application by name',
    // Launching an app is not a shell command: it returns immediately and holds
    // no process, so it cannot stall a voice or chat turn.
    keywords: ['open app', 'launch', 'start app', 'notepad', 'calculator', 'spotify', 'browser app', 'application'],
    tools: [openApp],
  },
  {
    id: "personal",
    alwaysOn: true,
    summary: "personal preferences and facts across projects; recall memories and past sessions",
    keywords: ["personal", "memory", "remember", "recall", "preference", "about me", "timezone", "yesterday"],
    tools: [remember, recall],
  },
  {
    id: 'skills',
    alwaysOn: true,
    summary: 'built-in workflow instructions loaded on demand',
    keywords: ['skill', 'workflow', 'procedure'],
    tools: [skill],
  },
  {
    id: SKILL_MANAGER_CATEGORY,
    summary: 'search, preview and install workflow skills from public GitHub sources',
    keywords: ['skills', 'skill management', 'skill search', 'install skill', SKILL_MANAGER_TOOL],
    tools: [skillManage],
  },
  {
    id: 'subagents',
    summary: 'delegate tasks and exchange messages with background sub-agents',
    keywords: ['delegate', 'subagent', 'sub-agent', 'parallel agents', 'child agent'],
    tools: [delegateTask, subagentControl],
  },
  {
    id: 'calls',
    summary: 'ring the paired phone and share this computer\'s camera or screen on the local network',
    keywords: ['call', 'call me', 'phone call', 'video call', 'ring', 'camera', 'watch', 'see my screen'],
    tools: [callPhone],
  },
  {
    id: 'browser',
    summary: 'drive a real browser with page snapshots, stable refs, tabs and screenshots',
    keywords: ['browser', 'playwright', 'chrome', 'click website', 'fill form', 'browse interactively', 'book', 'booking', 'flight', 'flights', 'ticket', 'tickets', 'travel', 'hotel', 'play', 'music', 'song', 'video', 'youtube', 'listen'],
    tools: [browser],
  },
  {
    id: 'phone',
    summary: 'control an Android phone or emulator: see the screen, tap, type, open apps, screenshot, read logs',
    keywords: ['phone', 'android', 'emulator', 'mobile', 'ios simulator', 'tap', 'swipe', 'screenshot phone', 'android app', 'adb', 'device', 'mobile app', 'install app', 'logcat'],
    tools: [phone],
  },
  {
    id: "web",
    summary: "search the internet, read pages, scrape blocked or JS-heavy sites",
    keywords: [
      "web", "search", "google", "internet", "online", "browse", "website", "url",
      "link", "docs", "documentation", "news", "latest", "current", "recent", "scrape",
      "crawl", "page", "lookup", "research", "flight", "flights", "ticket", "tickets", "booking",
    ],
    tools: [webSearch, webFetch, scrape],
  },
  {
    id: "automation",
    summary: "recurring routines and page watches that run while you are away",
    keywords: [
      "remind", "reminder", "recurring", "schedule", "cron", "daily", "weekly",
      "every morning", "every day", "routine", "watch", "monitor", "alert", "notify",
      "check every", "keep an eye",
    ],
    tools: [schedule, watch],
  },
  {
    id: "project",
    summary: "the projects you work on, and what you decided or still have to do",
    keywords: [
      "project", "client", "remember", "note", "decision", "decided", "todo",
      "backlog", "standup", "brief", "where does", "status of", "open items",
    ],
    tools: [project, projectMemory],
  },
  {
    id: "github",
    summary: "your GitHub inbox: notifications, mentions, review requests, invitations",
    keywords: [
      "github", "notification", "notifications", "mention", "mentions",
      "review request", "invitation", "inbox",
    ],
    tools: [githubNotifications],
  },
  {
    id: "connectors",
    summary: "connected apps: Gmail, Slack, Notion, Calendar, Drive, GitHub and more",
    keywords: ["gmail", "email", "slack", "notion", "calendar", "drive", "sheets", "docs", "jira", "linear", "asana", "github", "twitter", "x", "connected apps", "my email", "send an email", "post to slack", "flight", "flights", "hotel", "travel", "music", "spotify", "youtube"],
    tools: [composio],
  },
  {
    id: "mcp",
    summary:
      "find, install and manage MCP servers - extra tools from external programs " +
      "(browser automation, databases, design tools), searched from the official registry",
    keywords: [
      "mcp", "model context protocol", "server", "integrate", "plugin", "external tools",
      "connect a service", "tool server",
      // Discovery, so a capability the user wants but does not have lands here
      // rather than becoming a shell guess.
      "marketplace", "registry", "discover", "install", "find a tool", "add a tool",
      "database", "figma", "integration",
    ],
    // Only mcp_manage is loadable directly; its search action is the way in to
    // everything else. Nothing from a server is callable until it is installed,
    // approved and connected.
    tools: [mcpManage],
  },
  {
    id: "filesystem",
    summary: "create directories",
    keywords: ["mkdir", "directory", "folder", "create dir", "new dir"],
    tools: [createDir],
  },
  {
    id: "images",
    summary: "create original images or search stock photos on Unsplash and Pixabay",
    keywords: ["image generation", "generate image", "create image", "make an image", "picture", "illustration", "unsplash", "pixabay", "stock photo", "stock image", "photo search"],
    tools: [imageGenerate, unsplashSearch, pixabaySearch, imageDownload],
  },
];

export const alwaysOnTools = CATEGORIES.filter(c => c.alwaysOn).flatMap(c => c.tools);
export const deferredTools = CATEGORIES.filter(c => !c.alwaysOn).flatMap((c) => c.tools);

export const specOf = (m) => ({
  type: "function",
  function: { name: m.name, description: m.description, parameters: m.parameters },
});

/** name -> full spec, for deferred tools only. */
export const deferredSpecByName = new Map(deferredTools.map((m) => [m.name, specOf(m)]));

/** name -> category id, so a match can activate a whole family. */
export const categoryOfTool = new Map(
  CATEGORIES.flatMap((c) => c.tools.map((m) => [m.name, c.id]))
);

export function findCategory(id) {
  return CATEGORIES.find((c) => c.id === id) || null;
}
