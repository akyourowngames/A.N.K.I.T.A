/** Serialized into the selected ChatGPT page. Returns only visible sidebar chat rows. */
export function readChatList(config) {
  const origin = config.chatgptOrigin, out = [], seen = new Set();
  const excluded = '[hidden],[aria-hidden="true"],[inert],.clf-stream,.clf-stage,.clf-composer,.clf-boot,.markdown,[data-message-author-role]';
  for (const anchor of document.querySelectorAll('a[href]')) {
    if (anchor.closest(excluded) || anchor.getClientRects().length === 0) continue;
    let url;
    try { url = new URL(anchor.getAttribute('href'), location.href); } catch { continue; }
    if (url.origin !== origin) continue;
    const id = url.pathname.match(/^\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i)?.[1];
    if (!id || seen.has(id)) continue;
    const title = String(anchor.getAttribute('aria-label') || anchor.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    seen.add(id); out.push({ id, title: title.slice(0, config.maxIdChars) });
    if (out.length >= config.maxChats) break;
  }
  return out;
}
