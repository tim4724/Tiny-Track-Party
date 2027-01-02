// Passing the game on: the landing's Share button (display/deviceChoice.js) and
// the phone's paperballoon.games button after a cup (controller/main.js).

import { t } from './i18n.js';

// Copy with a graceful fallback for non-secure contexts where the async
// Clipboard API isn't available (older setups / plain http).
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall through to legacy path */ }
  const ta = document.createElement('textarea');
  try {
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand('copy');
  } catch (_) { return false; } finally { ta.remove(); }
}

// A tap sends `payload` ({ title, text, url }) through the phone's share sheet
// where there is one, otherwise its url onto the clipboard, with `label` saying
// so for a moment.
export function initShare(button, label, payload) {
  const action = label.parentElement;
  const shareText = label.textContent;
  let feedbackTimer;
  button.addEventListener('click', async () => {
    if (navigator.share && (!navigator.canShare || navigator.canShare(payload))) {
      // A refusal other than the person cancelling falls through to the clipboard.
      try { await navigator.share(payload); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const copied = await copyText(payload.url);
    // Replace the icons as well so feedback never pushes the label onto a second line.
    action.classList.add('has-feedback');
    label.textContent = t(copied ? 'copied' : 'copy_failed');
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      action.classList.remove('has-feedback');
      label.textContent = shareText;
    }, 2500);
  });
}
