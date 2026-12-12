// @ts-check
// One toast at a time, centred under the top bar: a line of text, an optional key hint and an
// optional action (Undo).
// It leaves after a few seconds or when the next one replaces it. The element stays in place, empty
// and invisible, so screen readers hear each toast through its live region.
// Live regions, the toast's included, say what comes while a modal dialog is open once it closes,
// and what comes while the cockpit leaves them inert once it exits.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/toast.js');
  const S = A.state, C = A.const;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  /**
   * Runs `say`, which writes the live region `el`, now; or, while a modal dialog that does not hold
   * `el` is open or `el` is inert (either hides `el` from assistive technology), once neither holds:
   * as the dialog closes or the cockpit exits (A.sayWhatWaited). A later call for `el` replaces one
   * still waiting. A page without the region (null) says nothing.
   * @param {Element | null} el @param {() => void} say
   */
  A.sayWhenHeard = function sayWhenHeard(el, say) {
    if (!el) return;
    const modal = document.querySelector('dialog:modal');
    if ((modal && !modal.contains(el)) || el.closest('[inert]')) {
      S.unheard.set(el, say);
      return;
    }
    S.unheard.delete(el);
    say();
  };

  /**
   * Writes `text` into the live region `el` when it changes, so a redraw does not say it again.
   * @param {Element | null} el @param {string} text
   */
  A.sayInRegion = (el, text) => A.sayWhenHeard(el, () => {
    if (el.textContent !== text) el.textContent = text;
  });

  /** Says what waited for each region that can now be heard; the rest keeps waiting. */
  A.sayWhatWaited = function sayWhatWaited() {
    for (const [el, say] of [...S.unheard]) A.sayWhenHeard(el, say);
  };

  // One listener for every region: close does not bubble, so it is heard in the capture phase. What
  // waited is written in a task after it, once the dialog's own close handling has moved focus.
  document.addEventListener('close', () => { setTimeout(A.sayWhatWaited, 0); }, true);

  /**
   * Shows a toast; behind a modal dialog, once it closes, its time starting then.
   * @param {string} text
   * @param {{ action?: { label: string, run: () => void }, hint?: Node | null }} [more]
   *   an action such as Undo, and a key hint such as "S shows it again" (A.keyChips)
   */
  A.showToast = function showToast(text, { action, hint } = {}) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    A.sayWhenHeard(toast, () => {
      clearTimeout(timer);
      AUR.clear(toast);
      toast.appendChild(AUR.el('span', 'toast-text', text));
      if (hint) toast.appendChild(hint);
      if (action) {
        toast.appendChild(AUR.button('btn btn--line', action.label, () => {
          A.dismissToast();
          action.run();
        }));
      }
      // Its time running out empties the screen alone; a toast waiting for a dialog still comes.
      timer = setTimeout(() => clearShown(toast), C.TOAST_MS);
    });
  };

  /** Empties the toast on screen; whether one was showing. @param {HTMLElement | null} toast */
  function clearShown(toast) {
    clearTimeout(timer);
    if (!toast || !toast.firstChild) return false;
    AUR.clear(toast);
    return true;
  }

  /** The viewer's dismissal: the toast on screen, and one waiting for a dialog to close; whether one was showing. */
  A.dismissToast = function dismissToast() {
    const toast = document.getElementById('toast');
    if (toast) S.unheard.delete(toast);
    return clearShown(toast);
  };
})();
