(() => {
  const STATE = {
    templates: [],
    map: new Map(),
    isExpanding: false,
    lastExpandAt: 0,
    lastToken: null,
    lastTarget: null
  };

  const KEY_DELIMS = new Set([' ', 'Enter', '.', ',', ';', ':', '!', '?', ')']);

  function loadTemplates() {
    chrome.storage.local.get({ templates: [] }, (data) => {
      const templates = Array.isArray(data.templates) ? data.templates : [];
      STATE.templates = templates;
      STATE.map = new Map(templates.map((t) => [t.trigger, t.text]));
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.templates) {
      const templates = Array.isArray(changes.templates.newValue)
        ? changes.templates.newValue
        : [];
      STATE.templates = templates;
      STATE.map = new Map(templates.map((t) => [t.trigger, t.text]));
    }
  });

  function isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    if (target.tagName === 'TEXTAREA') return true;
    if (target.tagName === 'INPUT') {
      const type = (target.type || '').toLowerCase();
      return type !== 'password' && type !== 'checkbox' && type !== 'radio' && type !== 'file' && type !== 'button' && type !== 'submit' && type !== 'reset';
    }
    return false;
  }

  function getDeepActiveElement(root) {
    let active = root.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function getEditableFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const candidates = [event.target, ...path];
    for (const node of candidates) {
      if (node && node.nodeType === Node.ELEMENT_NODE && isEditableTarget(node)) {
        return node;
      }
    }
    const active = getDeepActiveElement(document);
    if (isEditableTarget(active)) return active;
    return null;
  }

  function findToken(textBeforeCursor) {
    const match = textBeforeCursor.match(/(^|\s)(\S+)([\s.,;:!?]+)?$/);
    if (!match) return null;

    const token = match[2];
    if (!token || token.length < 1) return null;

    const trailing = match[3] || '';
    const trailingLen = trailing.length;
    const end = textBeforeCursor.length - trailingLen;
    const start = end - token.length;

    return { token, start, end, trailingLen };
  }

  function dispatchInputEvents(el, data) {
    if (typeof InputEvent === 'function') {
      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertText',
          data,
          composed: true
        })
      );
    } else {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setNativeValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
      return;
    }
    el.value = value;
  }

  function replaceInInput(el, info, replacement) {
    const { start, end, trailingLen } = info;
    const value = el.value;
    const before = value.slice(0, start);
    const after = value.slice(end);

    const nextValue = `${before}${replacement}${after}`;
    const nextCursor = start + replacement.length + trailingLen;

    const canSelect = typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number';
    if (typeof el.setRangeText === 'function' && canSelect) {
      el.setRangeText(replacement, start, end, 'end');
      if (typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(nextCursor, nextCursor);
      }
      dispatchInputEvents(el, replacement);
      return;
    }

    setNativeValue(el, nextValue);
    if (typeof el.setSelectionRange === 'function') {
      el.setSelectionRange(nextCursor, nextCursor);
    }

    dispatchInputEvents(el, replacement);
  }

  function getSelectionInfo(root) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return null;

    const preCaret = range.cloneRange();
    preCaret.selectNodeContents(root);
    preCaret.setEnd(range.endContainer, range.endOffset);

    return {
      selection,
      range,
      textBeforeCursor: preCaret.toString()
    };
  }

  function resolveOffset(root, offset) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let node = walker.nextNode();
    let remaining = offset;

    while (node) {
      const len = node.nodeValue.length;
      if (remaining <= len) {
        return { node, offset: remaining };
      }
      remaining -= len;
      node = walker.nextNode();
    }

    return null;
  }

  function setCaretByOffset(root, offset) {
    const selection = window.getSelection();
    if (!selection) return;

    const pos = resolveOffset(root, offset);
    if (!pos) return;

    const range = document.createRange();
    range.setStart(pos.node, pos.offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function replaceInContentEditable(root, info, replacement) {
    const { start, end, trailingLen } = info;
    const startPos = resolveOffset(root, start);
    const endPos = resolveOffset(root, end);
    if (!startPos || !endPos) return false;

    const range = document.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);

    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }

    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, replacement);
    } catch (err) {
      inserted = false;
    }

    if (!inserted) {
      range.deleteContents();
      const textNode = document.createTextNode(replacement);
      range.insertNode(textNode);

      root.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertText',
          data: replacement
        })
      );
    }

    const nextOffset = start + replacement.length + trailingLen;
    setCaretByOffset(root, nextOffset);

    return true;
  }

  function shouldIgnoreRepeat(target, token) {
    const now = Date.now();
    if (now - STATE.lastExpandAt > 120) return false;
    if (STATE.lastToken !== token) return false;
    if (STATE.lastTarget !== target) return false;
    return true;
  }

  function markExpanded(target, token) {
    STATE.lastExpandAt = Date.now();
    STATE.lastToken = token;
    STATE.lastTarget = target;
  }

  function runExpansion(target, textBeforeCursor, isContentEditable) {
    const info = findToken(textBeforeCursor);
    if (!info) return;
    if (shouldIgnoreRepeat(target, info.token)) return;

    const replacement = STATE.map.get(info.token);
    if (!replacement) return;

    STATE.isExpanding = true;
    markExpanded(target, info.token);
    try {
      if (isContentEditable) {
        replaceInContentEditable(target, info, replacement);
      } else {
        replaceInInput(target, info, replacement);
      }
    } finally {
      setTimeout(() => {
        STATE.isExpanding = false;
      }, 0);
    }
  }

  function handleInput(event) {
    if (STATE.isExpanding) return;
    if (!STATE.map.size) return;

    const target = getEditableFromEvent(event);
    if (!target) return;

    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      const pos = typeof target.selectionStart === 'number' ? target.selectionStart : target.value.length;
      if (pos == null) return;
      const textBefore = target.value.slice(0, pos);
      runExpansion(target, textBefore, false);
      return;
    }

    if (target.isContentEditable) {
      const selectionInfo = getSelectionInfo(target);
      if (!selectionInfo) return;
      runExpansion(target, selectionInfo.textBeforeCursor, true);
    }
  }

  function shouldHandleKey(event) {
    if (!event || !event.key) return false;
    if (KEY_DELIMS.has(event.key)) return true;
    return false;
  }

  function handleKeyup(event) {
    if (STATE.isExpanding) return;
    if (!STATE.map.size) return;
    if (!shouldHandleKey(event)) return;

    const target = getEditableFromEvent(event);
    if (!target) return;

    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      const pos = typeof target.selectionStart === 'number' ? target.selectionStart : target.value.length;
      if (pos == null) return;
      const textBefore = target.value.slice(0, pos);
      runExpansion(target, textBefore, false);
      return;
    }

    if (target.isContentEditable) {
      const selectionInfo = getSelectionInfo(target);
      if (!selectionInfo) return;
      runExpansion(target, selectionInfo.textBeforeCursor, true);
    }
  }

  document.addEventListener('input', handleInput, true);
  document.addEventListener('keyup', handleKeyup, true);

  loadTemplates();
})();
