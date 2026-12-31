<div align="center">

<img src="docs/images/banner-desktop.jpg" alt="Ankita desktop app — chat, projects and a phone call with a reason card" width="100%" />

# Ankita

**A calm, local-first AI companion for Windows.**
It chats, edits, browses and runs your work on the computer — and rings your phone with the reason when something needs you.

[![Stars](https://img.shields.io/github/stars/akyourowngames/A.N.K.I.T.A?style=flat-square&color=C3AEE6)](https://github.com/akyourowngames/A.N.K.I.T.A/stargazers)
[![Desktop release](https://img.shields.io/github/v/release/akyourowngames/A.N.K.I.T.A?style=flat-square&label=desktop)](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest)
[![Android](https://img.shields.io/github/v/release/akyourowngames/ankita-mobile?style=flat-square&label=android&color=3DDC84)](https://github.com/akyourowngames/ankita-mobile/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/akyourowngames/A.N.K.I.T.A/total?style=flat-square&color=8FD0A2)](https://github.com/akyourowngames/A.N.K.I.T.A/releases)
[![License](https://img.shields.io/github/license/akyourowngames/A.N.K.I.T.A?style=flat-square&color=C3AEE6)](LICENSE)
[![Platform](https://img.shields.io/badge/Windows-10%2F11-0078D6?style=flat-square&logo=windows&logoColor=white)](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest)
[![Electron](https://img.shields.io/badge/Electron-2B2E3A?style=flat-square&logo=electron&logoColor=9FEAF9)](https://www.electronjs.org/)
[![Issues](https://img.shields.io/github/issues/akyourowngames/A.N.K.I.T.A?style=flat-square&color=E0B05E)](https://github.com/akyourowngames/A.N.K.I.T.A/issues)
[![Last commit](https://img.shields.io/github/last-commit/akyourowngames/A.N.K.I.T.A?style=flat-square&color=8FD0A2)](https://github.com/akyourowngames/A.N.K.I.T.A/commits)

[⬇️ Download for Windows](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest) · [📱 Android companion](https://github.com/akyourowngames/ankita-mobile) · [🌐 Website](https://ankita-sable.vercel.app) · [📓 What's new](CHANGELOG.md)

</div>

> Featured on [AI Business](https://aibusiness.vc/startups/ankita-free-open-source-desktop-ai-companion-windows) — *“a free, open-source AI companion for Windows that asks before it acts and can undo what it did.”*

---

## 📖 Contents

- [✨ What Ankita is](#-what-ankita-is)
- [🧭 Highlights](#-highlights)
- [🖥️ A look inside](#️-a-look-inside)
- [📞 Calls that explain themselves](#-calls-that-explain-themselves)
- [🏗️ How it works](#️-how-it-works)
- [🔐 Privacy and permissions](#-privacy-and-permissions)
- [🚀 Install](#-install)
- [🧱 Stack](#-stack)
- [🧪 Verification](#-verification)
- [🤝 Community](#-community) · [Contributors](#contributors)
- [⭐ Star history](#-star-history)

---

## ✨ What Ankita is

Ankita is a desktop companion, not a chat window with a text box. It keeps your projects, your files, your memory and your phone in one place, and it does the boring middle part: opening apps, editing documents, running commands, reading the web — then telling you exactly what happened with receipts you can inspect and undo.

It runs on **your** computer, with **your** model key. Conversations, memory, files and pairing keys never leave the machine. When Ankita is unsure, it stops and asks instead of guessing, and every risky action passes the same approval gate.

And when it finishes something that needs you — a build failed, an approval is waiting, a job wants a decision — it can **call your Android phone** with a reason card that says why, how urgent, and what to do about it, in one tap.

## 🧭 Highlights

- 💬 **Chat that does the work** — ask once; Ankita opens apps, edits files, runs commands and browses the web, then reports what actually happened. Markdown, code, diffs and tool receipts stream into the conversation.
- 🛡️ **Approval first, undo always** — every risky action sits behind an approval that is re-checked on every click. Destructive actions can be undone, and one settings matrix governs every tool.
- 🧠 **Memory that argues back** — near-duplicates update the existing fact instead of doubling it, contradictions are flagged for you, and confirmations keep memories fresh instead of silently rewriting them.
- 🗂️ **Projects that stay in context** — a project keeps its folder, rules, tasks, notes, decisions and recent Git work together; subagents can run detached without losing their receipt.
- 🎙️ **Voice that stays open** — hands-free follow-ups, barge-in to interrupt, spoken progress for long jobs and a completion report, without a wake word after the first hello.
- ⏰ **Jobs that outlive the chat** — scheduled and background tasks finish in their own receipts, with budgets, quiet hours and a phone that can ring you when something needs a decision.
- 📱 **A phone that can call you** — pair the Android companion and Ankita rings it **with a reason card**: why, how urgent, which project. Approve, snooze or ask for text without answering; if you answer, duplex voice and live camera/screen video keep going over your local network.
- 🔌 **Yours to extend** — plugins, skills, MCP servers, channels (Telegram, Slack, Discord), custom providers and an OpenAI-compatible endpoint. Local-first by default; bring your own model.

## 🖥️ A look inside

<p align="center">
  <img src="docs/images/desktop-today.png" alt="Today dashboard with a calm briefing and quick actions" width="100%" />
  <br /><sub><b>Today</b> — one calm page for what needs you: unfinished requests, scheduled runs, waiting results and a daily briefing.</sub>
</p>

<table>
  <tr>
    <td width="58%"><img src="docs/images/desktop-chat.png" alt="Chat with Ankita" /><br /><sub><b>Chat</b> — the model, the plan and the receipts in one thread. Voice, schedule and work review sit in the header.</sub></td>
    <td width="42%"><img src="docs/images/desktop-settings.png" alt="Settings — model, providers, voice and permissions" /><br /><sub><b>Settings</b> — model, providers, voice, privacy and one permission matrix for every tool.</sub></td>
  </tr>
  <tr>
    <td width="42%"><img src="docs/images/desktop-projects.png" alt="Projects workspace" /><br /><sub><b>Projects</b> — folder, working rules, tasks and recent work kept together.</sub></td>
    <td width="58%"><img src="docs/images/phone-home.png" alt="Ankita on Android" /><br /><sub><b>Same companion on Android</b> — the safe way to reach you when you step away from the desk.</sub></td>
  </tr>
</table>

## 📞 Calls that explain themselves

A normal notification says *“something happened.”* A call from Ankita says:

> **Build failed on main** · urgent · *test/core/startup-profile.test.mjs — 2 failures* · Nightly build · waiting 12 min

Three things happen when you pair the phone:

1. **A reason card, before it rings.** The phone sees what happened, how urgent it is, which project or job it belongs to, and what your options are — **Approve**, **Snooze 15m**, **Text me** or **Decline** — without answering. Approving a reason resolves the actual request on the desktop.
2. **A call that is honest about silence.** Quiet cards never ring and group into one update. Normal calls are capped per day. Urgent calls use the alarm stream, ask once for Do-Not-Disturb access, and are the only tier that can break through a silenced phone.
3. **A live line when you answer.** Answering opens duplex voice plus the laptop camera or screen at ~12 fps, streamed over certificate-pinned HTTPS on your local network — no cloud relay, no frames written to disk. End call or switch camera/screen from the call card, or from the floating island on the desktop.

The island also shows the ringing and live call on the desktop itself, so you can see the phone's state without picking it up.

<table>
  <tr>
    <td width="33%"><img src="docs/images/phone-home.png" alt="Phone home screen with Ankita" /><br /><sub><b>Pocket companion</b> — chat, memory, tasks and notes with no computer needed.</sub></td>
    <td width="33%"><img src="docs/images/phone-chat.png" alt="Phone chat" /><br /><sub><b>Continue anywhere</b> — drafts per conversation and the same calm graphite look.</sub></td>
    <td width="33%"><img src="docs/images/phone-reasons.png" alt="Call reasons screen" /><br /><sub><b>Call reasons</b> — why Ankita reached out, with one-tap actions and “never call for this rule”.</sub></td>
  </tr>
</table>

## 🏗️ How it works

```mermaid
flowchart LR
    subgraph Desktop["🖥️ Desktop app · Electron"]
        UI["React UI<br/>chat · Today · projects · settings"]
        Island["Floating island<br/>voice + call cards"]
        Engine["Assistant engine<br/>conversations · memory · jobs"]
        Tools["Tool host<br/>shell · files · browser · apps · MCP"]
        Capture["Capture worker<br/>camera / screen · ffmpeg"]
        Bridge["Phone bridge<br/>pinned HTTPS on your LAN"]
    end
    Phone["📱 Android companion<br/>Expo + React Native"]
    Model["🧠 Model provider<br/>your key, your account"]
    World["🌐 Web, apps, MCP servers"]

    UI <--> Engine
    Island <--> Engine
    Engine <--> Tools <--> World
    Engine <--> Model
    Engine <--> Bridge <--> Phone
    Capture --> Bridge
```

| Piece | Role |
|---|---|
| **Electron shell** | Window, tray, floating island, voice, updater and the desktop-only tools |
| **Assistant engine** | Conversations, tools, approvals, memory, scheduler, subagents and receipts |
| **Tool host** | Shell, files, browser (Playwright / Chrome), apps and MCP — one policy gate decides |
| **Phone bridge** | LAN HTTPS with the certificate you scanned, pinned per device; NDJSON call stream at ~12 fps |
| **Android companion** | Expo + React Native with a native call service, CallStyle, alarm-stream urgent tier and certificate pinning |

A single turn looks like this:

1. **Ask.** Your message becomes a plan with the workspace root already chosen.
2. **Check.** Anything that touches files, devices, the browser or the network asks first — unless your auto mode already covers it.
3. **Act.** Tools run inside the workspace and stream progress back as receipts, not spinners.
4. **Report.** You get the result, the diff or the command output, plus an undo for destructive steps.
5. **Reach you.** If the turn outlives the chat, scheduled work can call your phone with the reason instead of a vague ping.

## 🔐 Privacy and permissions

Local-first means the boring, honest version: conversations, memory, files and pairing keys stay on your computer. Network calls go only to the provider and services you configure. The phone bridge never leaves your local network and trusts only your own CA fingerprint. There is no analytics inside your chats; the only outbound heartbeat is a pseudonymous daily install ping you can read about in the privacy panel.

Permissions come in three plain modes, shown on every chat:

- **Ask** — every risky step waits for you.
- **Auto (workspace)** — routine work inside the chosen folder flows; destructive and outside actions still ask.
- **Full access** — opt-in, confirmed, marked in the header and written to an audit trail.

Secrets are scrubbed from model traffic as you type, background children and phone sessions are capped at Auto or Ask, and quitting the app cancels detached work.

## 🚀 Install

**Windows 10/11** — grab the installer or the portable build from [Releases](https://github.com/akyourowngames/A.N.K.I.T.A/releases/latest). Updates are verified by signature and install in place.

**Android** — the companion app lives in [ankita-mobile](https://github.com/akyourowngames/ankita-mobile/releases/latest) (Android 7+). Pair it from **Settings → Phone** with the code and the certificate fingerprint.

**From source**

```powershell
git clone https://github.com/akyourowngames/A.N.K.I.T.A.git
cd A.N.K.I.T.A
npm ci
npm run desktop:dev
```

Other entry points: `npm run desktop:build` (typecheck + renderer), `npm run desktop:package:win` (Windows package), `npm test` (unit + browser suites).

## 🧱 Stack

| Layer | What it uses |
|---|---|
| Shell | Electron with a React + Vite renderer; a frameless floating island window |
| Engine | Node ESM — conversations, memory, jobs, subagents, approval queue |
| Tools | Playwright and Chrome CDP, shell, files, MCP servers, channels |
| Media | ffmpeg (`dshow` / `gdigrab`) capture worker at 12 fps camera, 6 fps screen |
| Phone link | LAN HTTPS with per-device certificate pinning; NDJSON frame stream |
| Android | Expo SDK 57 + React Native (New Architecture), Kotlin modules for TLS pinning and calls |
| Models | Any OpenAI-compatible provider, Anthropic, or a local endpoint |

## 🧪 Verification

Behavior is treated as evidence, not vibes. Measured on this repo: **197 unit test files** and **37 Playwright browser files** (about 17 minutes for the full `npm test`). The tiers in `scripts/test-tier.mjs` keep the loop honest:

```powershell
npm run test:changed   # while editing
npm run test:unit      # before pushing
npm run test:browser   # UI contracts, real Electron windows
npm test               # before a release
```

New behavior ships with a regression test that fails without the fix, and UI work is checked against a real window, not just a typecheck.

## 🤝 Community

### Contributors

Thank you to everyone who has helped build Ankita. Each person gets a place here, regardless of commit count.

<!-- contributors:start -->

- [<img src="https://avatars.githubusercontent.com/u/123736861?s=64" width="32" height="32" alt="" /> **@akyourowngames**](https://github.com/akyourowngames) — Krish Verma, creator and maintainer.
- [<img src="https://avatars.githubusercontent.com/u/199759237?s=64" width="32" height="32" alt="" /> **@Fikretsun**](https://github.com/Fikretsun) — Fixed a race that let multiple processes take the same file lock ([#108](https://github.com/akyourowngames/A.N.K.I.T.A/issues/108), [#109](https://github.com/akyourowngames/A.N.K.I.T.A/pull/109)).
- [<img src="https://avatars.githubusercontent.com/u/60192455?s=64" width="32" height="32" alt="" /> **@flaviomartil**](https://github.com/flaviomartil) — Flávio Martil added verified skills, per-app permissions and support for multiple custom providers ([#93](https://github.com/akyourowngames/A.N.K.I.T.A/pull/93), [#94](https://github.com/akyourowngames/A.N.K.I.T.A/pull/94), [#95](https://github.com/akyourowngames/A.N.K.I.T.A/pull/95)).
- [<img src="https://avatars.githubusercontent.com/u/266803699?s=64" width="32" height="32" alt="" /> **@Kartikey22196**](https://github.com/Kartikey22196) — Added ages to startup timings and dimmed stale measurements ([#110](https://github.com/akyourowngames/A.N.K.I.T.A/pull/110)).
- [<img src="https://avatars.githubusercontent.com/u/29032600?s=64" width="32" height="32" alt="" /> **@NipunaRanasinghe**](https://github.com/NipunaRanasinghe) — Added the Awesome AI Agents badge to the README ([#81](https://github.com/akyourowngames/A.N.K.I.T.A/pull/81)).
- [<img src="https://avatars.githubusercontent.com/u/256936659?s=64" width="32" height="32" alt="" /> **@Pradyumna-red**](https://github.com/Pradyumna-red) — Pradyumna Parida built [codebase-tour](skills/codebase-tour/SKILL.md), our first community skill ([#69](https://github.com/akyourowngames/A.N.K.I.T.A/pull/69)).

<!-- contributors:end -->

### Community proposals

- [@ayushkli86](https://github.com/ayushkli86) proposed showing duplicate skill names in the terminal and Skills settings while preserving which skill loads ([#100](https://github.com/akyourowngames/A.N.K.I.T.A/issues/100#issuecomment-8178511660)).

[GitHub contribution history](https://github.com/akyourowngames/A.N.K.I.T.A/graphs/contributors) · AI tools credited in commits include [Claude](https://github.com/claude) and [Copilot](https://github.com/apps/copilot-swe-agent).

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before you start, and keep changes focused — small, verified diffs land fastest.

## ⭐ Star history

<p align="center">
  <a href="https://star-history.com/#akyourowngames/A.N.K.I.T.A&Date">
    <img src="https://api.star-history.com/svg?repos=akyourowngames/A.N.K.I.T.A&type=Date" alt="Ankita star history" width="72%" />
  </a>
</p>

## 🔗 More

[Website](https://ankita-sable.vercel.app) · [Releases](https://github.com/akyourowngames/A.N.K.I.T.A/releases) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Android app](https://github.com/akyourowngames/ankita-mobile) · [MIT License](LICENSE)

<sub>Built by <b>Krish Verma</b> · A little companion, a lot more possible.</sub>
