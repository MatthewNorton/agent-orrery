'use strict';

// A document with just enough of the DOM for the renderer's row and card builders: elements that
// keep their class, text, children, attributes and listeners, to be read back by the tests. A
// child has one parent: placing it again moves it. `id`, `className` and `dataset` are plain
// fields, not attributes. Assert on what elements hold (ids, text, flags), never on elements:
// a failing assertion prints everything an element reaches.

/**
 * Listeners by event type; `fire` runs them with `event`, which gains counting preventDefault and
 * stopPropagation: all of them, or with `phase` 'capture' only those added for the capture phase.
 */
function listening() {
  const listeners = new Map();
  return {
    addEventListener(type, listener, options) {
      const capture = options === true || Boolean(options && options.capture);
      listeners.set(type, [...(listeners.get(type) || []), { listener, capture }]);
    },
    fire(type, event = {}, phase) {
      const sent = { prevented: 0, stopped: 0, ...event };
      sent.preventDefault = () => { sent.prevented++; };
      sent.stopPropagation = () => { sent.stopped++; };
      for (const { listener, capture } of listeners.get(type) || []) if (phase !== 'capture' || capture) listener(sent);
      return sent;
    },
  };
}

/** Sends `type` from `node` up through its ancestors, as focusin and focusout bubble. */
function bubble(node, type, event) {
  for (let at = node; at; at = at.parentNode) at.fire(type, event);
}

/** The attribute `[name="value"]` or the class `.name` picks, or none for `dialog:modal`; any other selector throws. */
function parseSelector(selector) {
  if (selector === 'dialog:modal') return {};
  const [, className] = /^\.([\w-]+)$/.exec(selector) || [];
  if (className) return { className };
  const [, name, value] = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector) || [];
  if (!name) throw new Error('fake selectors are [name="value"], .name and dialog:modal only: ' + selector);
  return { name, value };
}

/** Whether `node` is `inner` or holds it. */
function holds(node, inner) {
  for (let at = inner; at; at = at.parentNode) if (at === node) return true;
  return false;
}

/** What a node holds that a browser keeps as attributes: its fields, bar its children and functions. */
const NOT_ATTRIBUTES = new Set(['children', 'childNodes', 'firstChild', 'scrolledIntoView']);
/** An object's entries that hold values, as `name=value`, sorted; the attribute list by its names. */
const entries = (o) => (Array.isArray(o) ? o.map(({ name, value }) => [name, value]) : Object.entries(o))
  .filter(([, value]) => typeof value !== 'function').map(([key, value]) => key + '=' + value).sort().join('\n');
/**
 * Boolean fields a browser reflects as attributes: false removes the attribute, as never set.
 * (`inert` is kept as an attribute already.)
 */
const REFLECTED_BOOLEANS = new Set(['hidden', 'disabled']);

/**
 * As isEqualNode: the same tag, the same attributes (here also the fields a browser reflects as
 * attributes: id, className, title, disabled, hidden, dataset, the style's custom properties), the same
 * text and equal children in order. Listeners are not compared.
 */
function sameNode(a, b) {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return a === b;
  const fields = (node) => Object.keys(node).filter((key) => !NOT_ATTRIBUTES.has(key) && typeof node[key] !== 'function');
  const read = (node, key) => (REFLECTED_BOOLEANS.has(key) ? Boolean(node[key]) : node[key]);
  for (const key of new Set([...fields(a), ...fields(b), 'textContent'])) {
    const [x, y] = [read(a, key), read(b, key)];
    if (x && typeof x === 'object' ? !(y && typeof y === 'object') || entries(x) !== entries(y) : x !== y) return false;
  }
  return a.children.length === b.children.length && a.children.every((child, i) => sameNode(child, b.children[i]));
}

function fakeElement(tag) {
  const attributes = new Map();
  let modal = false;
  // Puts `node` among the children before `before` (at the end without one), out of where it was.
  const place = (node, before = null) => {
    if (node && typeof node === 'object') {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = element;
    }
    const at = before ? element.children.indexOf(before) : -1;
    element.children.splice(at < 0 ? element.children.length : at, 0, node);
    return node;
  };
  const element = {
    ...listening(),
    tagName: String(tag).toUpperCase(), nodeName: String(tag).toUpperCase(), nodeType: 1,
    className: '', textContent: '', title: '', tabIndex: 0,
    children: [], dataset: {},
    // A custom property is kept under its own name.
    style: { setProperty(name, value) { this[name] = value; } },
    append(...nodes) { for (const node of nodes) place(node); },
    appendChild: (node) => place(node),
    insertBefore: (node, before) => place(node, before),
    replaceChild(node, old) { place(node, old); return element.removeChild(old); },
    removeChild(node) {
      // As a browser does, a node that is not a child is refused.
      const at = element.children.indexOf(node);
      if (at < 0) throw new Error('fake removeChild: not a child of this ' + element.nodeName);
      // As in Chromium (seen in the app over CDP), focus in what leaves the page falls back to the
      // body, and the element that had it gets focusout, with no relatedTarget, before it goes.
      const document = node && typeof node === 'object' ? node.ownerDocument : null;
      const active = document && document.activeElement;
      if (active && active !== document.body && holds(node, active)) {
        document.activeElement = document.body;
        if (document.hasFocus()) bubble(active, 'focusout', { target: active, relatedTarget: null });
      }
      element.children.splice(at, 1);
      if (node && typeof node === 'object') node.parentNode = null;
      return node;
    },
    remove() { if (element.parentNode) element.parentNode.removeChild(element); },
    get firstChild() { return element.children[0] || null; },
    get childNodes() { return element.children; },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
    hasAttribute: (name) => attributes.has(name),
    removeAttribute(name) { attributes.delete(name); },
    get attributes() { return [...attributes].map(([name, value]) => ({ name, value })); },
    contains: (node) => holds(element, node),
    get inert() { return attributes.has('inert'); },
    set inert(on) { if (on) attributes.set('inert', ''); else attributes.delete('inert'); },
    /** This element or the nearest ancestor that has attribute `[name]`; no other selector is known. */
    closest(selector) {
      const [, name] = /^\[([\w-]+)\]$/.exec(selector) || [];
      if (!name) throw new Error('fake closest knows [name] only: ' + selector);
      for (let node = element; node; node = node.parentNode) if (node.hasAttribute(name)) return node;
      return null;
    },
    /**
     * Whether the element is on the page and shows, by the `display` and `opacity` its document's
     * `styleOf` (a page's stand-in for its CSS) gives it and each ancestor.
     */
    checkVisibility(options = {}) {
      const document = element.ownerDocument;
      if (!document || !holds(document, element)) return false;
      for (let node = element; node !== document; node = node.parentNode) {
        const style = document.styleOf(node);
        if (style.display === 'none' || (options.checkOpacity && style.opacity === 0)) return false;
      }
      return true;
    },
    /** Whether `[name="value"]`, `.name` or `dialog:modal` picks this element; no other selector is known. */
    matches(selector) {
      const { name, value, className } = parseSelector(selector);
      if (className) return element.classList.contains(className);
      return name ? element.getAttribute(name) === value : modal;
    },
    isEqualNode: (other) => sameNode(element, other),
    /** The first element below this one that `selector` picks (see matches). */
    querySelector(selector) {
      parseSelector(selector);
      for (const child of element.children) {
        if (!child || typeof child !== 'object') continue;
        if (child.matches(selector)) return child;
        const below = child.querySelector(selector);
        if (below) return below;
      }
      return null;
    },
    scrolledIntoView: 0,
    scrollIntoView() { element.scrolledIntoView++; },
    // As in a browser, a disabled control does not take focus, and a focus change sends `focusout`
    // up from the element that had it, then `focusin` up from this one; the body is no relatedTarget.
    // While the window is away, focus moves with no event: the window sends it as it comes back.
    focus() {
      const document = element.ownerDocument;
      if (element.disabled || !document || document.activeElement === element) return;
      const previous = document.activeElement === document.body ? null : document.activeElement;
      document.activeElement = element;
      if (!document.hasFocus()) return;
      if (previous) bubble(previous, 'focusout', { target: previous, relatedTarget: element });
      bubble(element, 'focusin', { target: element, relatedTarget: previous });
    },
    /** Focus goes to the body: `focusout` here, and no `focusin` anywhere. */
    blur() {
      const document = element.ownerDocument;
      if (!document || document.activeElement !== element) return;
      document.activeElement = document.body;
      if (document.hasFocus()) bubble(element, 'focusout', { target: element, relatedTarget: null });
    },
    classList: {
      contains: (name) => element.className.split(' ').includes(name),
      add(name) { if (!this.contains(name)) element.className = (element.className + ' ' + name).trim(); },
      remove(name) { element.className = element.className.split(' ').filter((part) => part !== name).join(' '); },
      toggle(name, on = !this.contains(name)) { if (on) this.add(name); else this.remove(name); },
    },
  };
  // A dialog shown with showModal() is `dialog:modal` until close(), which queues `close` as a task,
  // as Chromium does: it is sent when the test runs its document's tasks (runTasks). It does not
  // bubble, so its ancestors' capture listeners hear it, then its own.
  if (element.tagName === 'DIALOG') {
    Object.assign(element, {
      open: false,
      showModal() { element.open = true; modal = true; },
      close() {
        if (!element.open) return;
        element.open = false;
        modal = false;
        element.ownerDocument.queueTask(() => {
          const path = [];
          for (let node = element.parentNode; node; node = node.parentNode) path.unshift(node);
          for (const node of path) node.fire('close', { target: element }, 'capture');
          element.fire('close', { target: element });
        });
      },
    });
  }
  // Not enumerable, so an inspected element lists what it holds and not the page above it.
  Object.defineProperty(element, 'isConnected', {
    get: () => Boolean(element.ownerDocument) && holds(element.ownerDocument, element),
  });
  return Object.defineProperty(element, 'parentNode', { value: null, writable: true });
}

/**
 * A document whose getElementById makes each element the first time it is asked for. Given `ids`,
 * the page holds those elements and the ones code puts under `body` with an id, no others. They are
 * not on the page (under `body`) until placed there. Its window is `defaultView`. Its tasks (a
 * dialog's close event, a 0 ms timer of fakeTimers) wait until the test calls runTasks().
 */
function fakeDocument(ids) {
  const document = fakeElement('#document');
  // Not enumerable, so an inspected element does not take the whole page with it.
  const createElement = (tag) => Object.defineProperty(fakeElement(tag), 'ownerDocument', { value: document });
  const byId = new Map((ids || []).map((id) => [id, createElement('div')]));
  const body = document.appendChild(createElement('body'));
  const tasks = [];
  Object.assign(document, {
    createElement,
    body,
    activeElement: body,
    queueTask: (task) => { tasks.push(task); },
    /** Runs the queued tasks in order, and those they queue, until none is left. */
    runTasks() { while (tasks.length) tasks.shift()(); },
    // Every element shows unless a page says otherwise (checkVisibility).
    styleOf: () => ({ display: 'block', opacity: 1 }),
    getElementById(id) {
      if (!ids && !byId.has(id)) byId.set(id, createElement('div'));
      // A child may be text (a string), which holds no element.
      const placed = (node) => node && typeof node === 'object' && (node.id === id ? node : node.children.map(placed).find(Boolean));
      return byId.get(id) || (ids && placed(body)) || null;
    },
  });
  return Object.defineProperty(document, 'defaultView', { value: fakeWindow(document) });
}

/**
 * The window of `document`, which `blur()` sends away and `focus()` brings back, with the events
 * Chromium sends (seen in the app over CDP): leaving, `focusout` up from the focused element and then
 * the window's `blur`; coming back, the window's `focus` and then `focusin` up from that element,
 * with no relatedTarget either way.
 */
function fakeWindow(document) {
  let focused = true;
  const active = () => (document.activeElement === document.body ? null : document.activeElement);
  const window = {
    ...listening(),
    blur() {
      if (!focused) return;
      if (active()) bubble(active(), 'focusout', { target: active(), relatedTarget: null });
      focused = false;
      window.fire('blur', { target: window });
    },
    focus() {
      if (focused) return;
      focused = true;
      window.fire('focus', { target: window });
      if (active()) bubble(active(), 'focusin', { target: active(), relatedTarget: null });
    },
  };
  document.hasFocus = () => focused;
  return window;
}

/**
 * A page's setTimeout and clearTimeout on `document`: a 0 ms timer is one of its tasks (runTasks);
 * a longer one runs only when the test calls expire(). running() counts the longer ones.
 */
function fakeTimers(document) {
  const held = new Map(), cleared = new Set();
  let next = 0;
  return {
    setTimeout(fn, ms = 0) {
      const id = ++next;
      if (ms > 0) held.set(id, fn);
      else document.queueTask(() => { if (!cleared.has(id)) fn(); });
      return id;
    },
    clearTimeout(id) { held.delete(id); cleared.add(id); },
    running: () => held.size,
    expire() { for (const [id, fn] of [...held]) { held.delete(id); fn(); } },
  };
}

/**
 * A page's requestAnimationFrame: each frame asked for waits in `frames` until the test runs it.
 * runFrames() runs those asked for so far; one that a frame asks for waits for the next run.
 */
function fakeFrames() {
  const frames = [];
  return {
    frames,
    requestAnimationFrame: (fn) => frames.push(fn),
    runFrames() { for (const frame of frames.splice(0)) frame(); },
  };
}

/** The text a node shows: its own, then its children's, in order. */
function textOf(node) {
  if (node == null || typeof node !== 'object') return node == null ? '' : String(node);
  return String(node.textContent || '') + node.children.map(textOf).join('');
}

/** Every text written into `el`, the same text included, from now on; `el` reads the last, or its text now. */
function spyText(el) {
  const said = [];
  let text = el.textContent;
  Object.defineProperty(el, 'textContent', { get: () => text, set: (next) => { said.push(next); text = next; } });
  return said;
}

/** Every element at or under `node` that has class `name`, in order. */
function withClass(node, name) {
  if (node == null || typeof node !== 'object') return [];
  return [...(node.classList.contains(name) ? [node] : []), ...node.children.flatMap((child) => withClass(child, name))];
}

module.exports = { fakeDocument, fakeElement, fakeFrames, fakeTimers, spyText, textOf, withClass };
