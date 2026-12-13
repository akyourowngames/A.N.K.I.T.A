<div align="center">

<img src="docs/images/hero.jpg" alt="Ankita — a little companion, a lot more possible." width="100%" />

# 🤖 Ankita AI

**Your open-source, local-first personal AI companion for Windows.**
Chat, files, terminal, browser and your phone — one calm companion that asks before it acts.

[![Stars](https://img.shields.io/github/stars/akyourowngames/A.N.K.I.T.A?style=flat-square&color=C3AEE6)](https://github.com/akyourowngames/A.N.K.I.T.A/stargazers)
[![Release](https://img.shields.io/github/v/release/akyourowngames/A.N.K.I.T.A?style=flat-square&label=desktop)](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest)
[![Android](https://img.shields.io/github/v/release/akyourowngames/ankita-mobile?style=flat-square&label=android&color=3DDC84)](https://github.com/akyourowngames/ankita-mobile/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/akyourowngames/A.N.K.I.T.A/total?style=flat-square&color=8FD0A2)](https://github.com/akyourowngames/A.N.K.I.T.A/releases)
[![License](https://img.shields.io/github/license/akyourowngames/A.N.K.I.T.A?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Windows-10%2F11-0078D6?style=flat-square&logo=windows&logoColor=white)](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest)

[⬇️ Download for Windows](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest) · [📱 Android companion](https://github.com/akyourowngames/ankita-mobile) · [🌐 Website](https://ankita-sable.vercel.app) · [📓 What's new](CHANGELOG.md)

</div>

> Featured on [AI Business](https://aibusiness.vc/startups/ankita-free-open-source-desktop-ai-companion-windows) — *“a free, open-source AI companion for Windows that asks before it acts and can undo what it did.”*

## ✨ Why Ankita

- 💬 **Chat that does the work** — ask once; Ankita opens apps, edits files, runs commands and browses the web, then tells you what actually happened. Markdown, code, diffs and receipts stream into the conversation.
- 🛡️ **Approval first, undo always** — every risky action sits behind four tiers of approval, re-checked on every click. Destructive actions can be undone, and one settings matrix governs every tool.
- 🧠 **Memory that argues back** — near-duplicates update the existing fact instead of doubling it, contradictions are flagged for you, and confirmations keep memories fresh instead of silently rewriting them.
- 🗂️ **Projects that stay in context** — a project keeps its folder, rules, tasks, notes, decisions and recent Git work together; subagents can run detached without losing their receipt.
- 🎙️ **Voice that stays open** — hands-free follow-ups, barge-in to interrupt, spoken progress for long jobs and a completion report, without a wake word after the first hello.
- ⏰ **Jobs that outlive the chat** — scheduled and background tasks finish in their own receipts, with budgets, quiet hours and a phone that can ring you when something needs a decision.
- 📱 **A phone that can call you** — pair the Android companion and Ankita can ring it **with a reason card**: why, how urgent, which project. Approve, snooze or ask for text without answering; if you do answer, duplex voice and live camera/screen video keep going over your local network.
- 🔌 **Yours to extend** — plugins, skills, MCP servers, channels (Telegram/Slack/Discord), custom providers and an OpenAI-compatible endpoint. Local-first by default; bring your own model.

## 📸 A look inside

<table>
  <tr>
    <td width="62%"><img src="docs/images/desktop-projects.jpg" alt="Projects workspace" /><br /><sub><b>Projects</b> — every folder, rule and decision in one place.</sub></td>
    <td width="38%"><img src="docs/images/put-subagents-to-work.jpg" alt="Subagents at work" /><br /><sub><b>Subagents</b> — detached work with live receipts.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/phone-chat.png" alt="Ankita on Android" width="34%" /><br />
  <sub><b>Same companion on Android</b> — calls with reason cards, live video, memory and approvals.</sub>
</p>

## 🚀 Install

**Windows 10/11** — grab the installer or portable build from [Releases](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest). Updates are verified by signature and install in place.

**Android** — the companion app lives in [ankita-mobile](https://github.com/akyourowngames/ankita-mobile/releases/latest) (Android 7+).

**From source**

```powershell
git clone https://github.com/akyourowngames/A.N.K.I.T.A.git
cd A.N.K.I.T.A
npm ci
npm run desktop:dev
```

Other entry points: `npm run desktop:build` (typecheck + renderer), `npm run desktop:package:win` (signed Windows package), `npm test` (unit + browser suites).

## 🧱 How it works

| Piece | Role |
|---|---|
| **Electron shell** | Window, tray, floating island, updater, desktop-only tools |
| **Assistant engine** | Conversations, tools, approvals, memory, scheduler, subagents |
| **Tool host** | Shell, files, browser (Playwright/Chrome), apps, MCP — one policy gate |
| **Phone bridge** | LAN HTTPS with your scanned certificate, pinned per device |
| **Android companion** | Expo + React Native, native call service, live camera/video over the same pairing |

## 🔐 Privacy

Local-first: conversations, memory, files and pairing keys stay on your computer. Network calls go only to the provider and services you configure; the phone bridge never leaves your local network and uses your own CA fingerprint. There is no analytics in your chats — the only outbound heartbeat is a pseudonymous daily install ping you can read about in the privacy panel.

## ⭐ Star history

<p align="center">
  <a href="https://star-history.com/#akyourowngames/A.N.K.I.T.A&Date">
    <img src="https://api.star-history.com/svg?repos=akyourowngames/A.N.K.I.T.A&type=Date" alt="Ankita star history" width="72%" />
  </a>
</p>

## Community contributions

- [Pradyumna Parida (@Pradyumna-red)](https://github.com/Pradyumna-red) — the [codebase-tour skill](skills/codebase-tour/SKILL.md), our first community skill ([PR #69](https://github.com/akyourowngames/A.N.K.I.T.A/pull/69)).
- [Flávio Martil (@flaviomartil)](https://github.com/flaviomartil) — safer connected-app permissions: per-app allow/ask/always/deny rules with a visible policy in Plugins ([PR #94](https://github.com/akyourowngames/A.N.K.I.T.A/pull/94)).

## 🔗 More

[Website](https://ankita-sable.vercel.app) · [Releases](https://github.com/akyourowngames/A.N.K.I.T.A/releases) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [MIT License](LICENSE) · [Android app](https://github.com/akyourowngames/ankita-mobile)

<sub>Built by <b>Krish Verma</b> · A little companion, a lot more possible.</sub>
