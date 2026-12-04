// The isolated content-script world owns messaging and page extraction.
// Module imports from sandboxed or cross-origin subframes are rejected by
// Chrome; the top frame owns the page helper.
if (window.top === window) void import(chrome.runtime.getURL('browser-helper/content.mjs'));
