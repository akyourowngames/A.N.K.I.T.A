# Use ChatGPT in ANKITA or Chrome

Choose **ChatGPT Browser** in Settings → Providers and save. This uses your
selected browser conversation and its current model. Your ChatGPT account's
limits still apply. Ordinary chat needs no API chat key or running CoS app.

Choose **ANKITA window** and click **Open ANKITA window**. A small browser window opens.
Sign in there once. Your sign-in stays in ANKITA's own browser storage. You do
not need an extension or a pairing link for this option. **Show ChatGPT** brings
the window back; closing its window hides it while ANKITA remains open.

Already signed in in Chrome? After opening the built-in window, click **Use my
Chrome sign-in** in ANKITA. In Chrome, open **ANKITA ChatGPT Companion**, select
your signed-in ChatGPT tab and click **Bring Chrome sign-in to ANKITA**. Chrome
asks for its optional cookie permission from that click. This is the same kind
of explicit transfer used by CoS. You do not type your email or password again.
The extension must be reloaded once after this update to add that button.

Only the complete ChatGPT session cookie is handed to ANKITA's own browser jar.
No password, unrelated cookie, whole profile or cookie value goes into app
settings, logs, model prompts or MCP results. Chrome's own sign-in is unchanged.
The offer expires after 15 minutes and is cancelled by Stop/disconnect; partial
imports roll back. An already active ANKITA sign-in is not overwritten. The
local credential handoff is not proof that ChatGPT accepted the imported session;
the real signed-in chat must still pass its ordinary readiness and reply checks.

Choose **My Chrome** and click **Use my Chrome** to use Chrome's existing sign-in. Install the bundled
**ANKITA ChatGPT Companion** once using Chrome's Extensions page and Developer
mode. Use ANKITA's **Open companion folder** button to find the single
extension folder. It includes ChatGPT connection, browser control and page
capture. If you previously loaded the separate Browser Companion, remove that
old entry after loading the unified folder and pair browser control again.
Reload an older copy after updating. If its popup still appears as a narrow strip, open
`chrome://extensions` and click **Reload** for ANKITA ChatGPT Companion. Click
**Use my Chrome** in ANKITA: the companion finds the
local app automatically. No link needs copying. If Chrome is already running,
ANKITA uses its current profile; otherwise it opens installed Chrome. If there
is already a ChatGPT tab, ANKITA uses the active one on first connection. A
blank ChatGPT home is **not** turned into an ANKITA conversation. Choose an
existing chat from the picker instead. The picker reads the chats visible in
ChatGPT's sidebar (up to 100) and also includes open ChatGPT tabs. If the
sidebar is collapsed, expand it and click **Refresh chats**. Choosing a chat
that is not open reuses a ChatGPT tab and opens that exact conversation. If
Chrome has no ChatGPT tab yet, ANKITA opens ChatGPT home so the chat list can
load, even when another Chrome window is open. It does not copy or reset a
profile. The picker stays usable while ANKITA works; switching chats waits for
any reply to finish. The companion reconnects automatically and reads only
ChatGPT pages; page reading is limited to the chat bound to ANKITA. Click
**Disconnect** in the companion popup to stop that link.
If Chrome has put its companion to sleep, its browser-owned wake alarm checks
again within roughly 30 seconds. Active messages use the normal faster poll.
Disconnect stops both the connection and that wake alarm.

Each teammate and workspace gets its own remembered chat. On reconnect, ANKITA
opens that teammate's last chat automatically. If you focus another ChatGPT tab
that already has a conversation, ANKITA follows it after any in-flight reply is
settled, then remembers it for that teammate. A blank **New chat** is ignored;
choose an existing conversation in the chat picker instead. Changing teammates
still waits for an active reply to finish or Stop to be confirmed. The model
selected in ChatGPT stays selected. Use Chrome if your sign-in provider refuses
the built-in browser.
Google can reject direct sign-in inside an embedded window. Use **Use my Chrome
sign-in** or **My Chrome** in that case. The Chrome transfer has reached a Ready
signed-in window on Windows. Hosted messages passed in both modes; the built-in
mode also passed file, command, job-status and read-only desktop checks. Other
accounts and platforms still need their own checks. If ChatGPT's sidebar covers the typing box in the compact
window, close that sidebar before sending.

Old explicit pairings still work in the companion's advanced pairing section.
Normal new connections use neither that section nor a public MCP URL.

You can also switch with **Use my Chrome** or **Use ANKITA window** directly
above the message box. **Browser settings** opens the two visible browser
choices and the companion folder. Your typed draft stays in place when you
switch. Finish or stop an unfinished reply first. If another teammate owns it,
**Open other teammate** takes you back to that teammate.

## Replies, images and working folders

A final answer appears in ANKITA as ChatGPT writes it; the turn ends only after
the reply's own completion receipt. A reply that is still being checked keeps its
readable partial text, so ANKITA does not sit on an empty "thinking" card when
ChatGPT already shows words on the page.

When you start from a blank new chat, ChatGPT moves that tab to a real
conversation after your first message. ANKITA follows that new conversation
automatically, even before the answer row becomes readable, and keeps the same
tab. It should not disconnect or ask you to choose the chat again. While a
message, reply or Stop is active, the companion checks four times a second
instead of every two seconds, so partial text appears much sooner. If ChatGPT
never confirms the message, ANKITA marks it uncertain after about 45 seconds
instead of waiting forever.

Markdown image links in a reply render as real images. A search request without
an image link shows a short "Image preview unavailable" notice instead of raw
`image_group` text, and a picture that fails to load becomes "Image could not be
loaded" with an **Open image** link instead of a broken icon. Code, links and
ordinary Markdown stay readable.

Commands run in the selected project folder. With **No project**, typed chats and
scheduled work use ANKITA's shared default folder under the app-data
`chatgpt-workspace` directory; **Work review** shows the same folder. If a folder
has been removed, the command reports that exact folder instead of a spawn error.
The browser conversation has no extra command sandbox: absolute paths still work,
as the system prompt states.

Settings → Plugins → Skills lists any installed skill that could not load and the
reason. Asking for that skill returns the same reason, so a malformed or missing
skill does not silently disappear.

## Let ChatGPT use ANKITA tools

Open **Let ChatGPT use ANKITA's tools** in the connection panel. **ANKITA Core**
is the single app for all admitted tools: selected-workspace files and commands,
browser and computer controls, connected plugins, and ChatGPT worker launch.
Every call still uses the selected workspace, current approval rules, allowed
tool set, and computer pointer ownership.

Use the panel's **Open tunnels** and **Open API keys** links. Create one
dedicated OpenAI tunnel associated with your ChatGPT workspace. Enter its ID
and a restricted key with **Tunnels Read and Use**, then click **Connect
tools**. The key is saved through the device's secure storage. In ChatGPT,
create one MCP app named **ANKITA Core**, select this tunnel and choose **No
authentication**. Complete ChatGPT's account and tool permission prompts
yourself.

If an existing tunnel or MCP app was set up under the former Core, Desktop or
Plugins groups, ANKITA keeps one saved tunnel (active Core first, then active
Plugins, then active Desktop; otherwise saved Core, Plugins, then Desktop) and
migrates its saved key to Core storage. Update or recreate the ChatGPT app to use **ANKITA Core** and
the Core tunnel. Old encrypted key entries remain in the local vault but are no
longer used. A manually connected Computer Use driver remains managed in
ANKITA's **Plugins → Computer Use** settings; its tools are available through
the single Core app when connected.

Use **Open ChatGPT apps** to create the MCP app. Choose **Tunnel**, select that
tunnel, and choose **No authentication**. Complete ChatGPT's account and tool
permission prompts yourself. A card saying **Connected** in ANKITA confirms
the tunnel connection; the matching app must also appear on ChatGPT's Plugins
page and be enabled in your selected chat. Desktop actions retain ANKITA's
owned pointer; blocked tool tiers remain blocked.

The single tool card starts as a small row. **Include connected apps automatically**
adds the real Core app tag when you send from ANKITA. Change the name if your
installed ChatGPT app has a different name, then save it. If ChatGPT still calls
the connection **ANKITA Proof**, keep that name; ANKITA now adopts the app name
that ChatGPT previously accepted instead of resetting it to **ANKITA Core**.
Restart ANKITA once after this update so the saved name is corrected. You do not
need to rename the ChatGPT app. If the settings page detects another installed
name, **Use this app name** adopts it in one click. If a name still cannot be
matched, ANKITA sends that message once without app tags so the answer still
arrives, and shows a notice that tools were not included. It never resends after
a tag may already have been clicked. If ChatGPT never confirms that it received
the message, ANKITA stops waiting after about 45 seconds, marks it uncertain and
tells you to check the selected chat; it does not send it again.
You can turn automatic tags off and save for chats using ChatGPT's own tools,
such as image creation, which can behave differently when app tags are present.

The shared page observer starts before a new chat loads, so it can read the app
list ChatGPT already fetches. ANKITA can also remember the actual app name and
ID after one of its own native requests proves that identity in the same chat.
For example, a Core app called **ANKITA Proof** stays the saved Core name.
A different tunnel, explicit name change or complete contrary app list revokes
that remembered selection. New chats still need current app evidence. Missing
or duplicate apps fall back to a no-tag send before anything is clicked; ANKITA
does not guess a different app.

**Connection files missing** means setup cannot start yet. Restart the updated
app, then click **Check connection files**. The button becomes available when
the helper files are present; installing a ChatGPT app alone cannot supply them.

For ordinary file and command tools, **Always allow** applies to later browser
actions for that teammate during this app session. Your saved automatic-action
setting also applies to browser tools. Core uses already connected tools;
changing global plugin or MCP connections remains in ANKITA's settings.

If the driver says its session has ended, stop computer control and connect
again yourself. ANKITA does not silently restart a stopped computer session.

Keep pairing links and keys in their setup fields. The local pairing link is
different from a public MCP server URL. You do not need a public URL or a
temporary Cloudflare tunnel for this product path.

## Stop, files and recovery

Stop records cancellation before another Send or action can be admitted. It
cancels owned tools and commands and ends the pointer session. ANKITA leaves
your Chrome and user apps open. Its native ChatGPT Stop targets only the
owned reply and is best-effort. ANKITA no longer waits for a Stop confirmation
before letting you continue: if ChatGPT still shows a Stop button, press it in
the chat. Your next message starts a fresh send epoch; if ChatGPT is still
generating, it refuses that message instead of running two answers.

Attachments use the existing desktop size and type limits. Extracted documents
are uploaded as named text files, with page images when available. ANKITA waits
for exact new native attachment tiles and upload readiness before Send. Existing
human drafts or attachments are preserved, and unconfirmed uploads are refused.
Attachment acceptance does not establish how well the selected model understood
an image or document.

On restart, an encrypted saved pairing can reopen its same loopback reader.
It launches no native action helper and sends no saved question again. A
previous accepted or uncertain reply appears beside the message box with a
**Read reply** button (also available as **Resume saved reply** in settings). It
reads that reply's original receipt; it does not repeat a tool action. If the
remembered port or secure storage is unavailable, open the selected browser again.
Disconnect is remembered and requires an explicit new connection.

Recovery also updates while ANKITA stays open. Observing the same chat keeps
its original reply. After a local Stop you can switch chats immediately; an
accepted but unfinished reply still offers **Read reply**. If the selected tab
temporarily disappears, ANKITA keeps its receipt and waits for that same tab
instead of losing it. Clear removes the local chat and checklist without
forgetting action receipts.

If ChatGPT briefly shows **Error in message stream** after accepting your
question, ANKITA keeps reading that exact reply. A later completed answer can
appear here during the first setup, without restarting or sending it again.
The message box shows **Still checking this reply**, and Stop remains available
for the same generation. Native tool actions pause during the warning; reading
the answer does not restart them. If no answer arrives, use **Show ChatGPT** to
check the original chat. An unsent question reports that it was not sent,
instead of waiting for a reply. Quota and sign-in notices still need attention
in ChatGPT before reading can resume.

ChatGPT quota, authorization, model and refusal notices stop this path. Check
the actual notice in the selected chat before resuming. ANKITA does not switch
accounts, models or chats or start an API provider to work around it. Notice
recognition currently covers bounded English semantic alerts; unknown page
variants can remain unconfirmed.

**Take this context to another chat** copies your objective, selected project,
confirmed action results, unresolved receipts and corrections. Choose the
destination yourself. Its first message still needs native acceptance proof.
Inspect unconfirmed actions before repeating them.

## Development and packaging

`npm run desktop:dev` and `npm run desktop:start` prepare connection resources
automatically before launch. A complete checksum-verified cache avoids another
download. Run `npm run desktop:resources` explicitly to prepare them or before
packaging. It generates the companion wire/manifest, copies browser controls
into that same extension folder and prepares the pinned official Windows x64
native helper and full publisher notices. The package includes one extension
folder as real files outside ASAR; runtime paths come from Electron. Other native helper
platforms are not yet verified.

Desktop encrypted keys follow the app's browser profile. Development and normal
installs keep separate vaults so saving a key in one cannot make it unreadable in
the other. On first use, the old encrypted file is copied without removing or
overwriting it. A key encrypted by another profile may still need to be entered
in the current one; copying encrypted bytes cannot unlock them. Do not delete
the old profile or its key file when investigating that message.

`scripts/verify-chatgpt-browser.mjs --executable <owned packaged executable>`
exercises actual Electron, OS-encrypted pairing, attachment acceptance, crash
recovery, explicit resume and owned Stop using an isolated native-DOM browser
fixture. That trace is separate from hosted ChatGPT account verification.
See `docs/chatgpt-browser-verification.md` for exact evidence and remaining gates.
