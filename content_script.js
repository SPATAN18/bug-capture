(() => {
  if (globalThis.__bugCaptureContentScriptLoaded) return;
  globalThis.__bugCaptureContentScriptLoaded = true;

  let isRecording = false;
  let listenersAttached = false;
  let lastUrl = location.href;

function getLabelForControl(control) {
  if (!control) return "";
  const aria = control.getAttribute?.("aria-label");
  if (aria) return aria.trim();
  const labelledBy = control.getAttribute?.("aria-labelledby");
  if (labelledBy) {
    const el = document.getElementById(labelledBy);
    if (el?.innerText) return el.innerText.trim();
  }
  if (control.labels && control.labels.length) {
    const labelText = control.labels[0].innerText?.trim();
    if (labelText) return labelText;
  }
  const id = control.getAttribute?.("id");
  if (id) {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (label?.innerText) return label.innerText.trim();
  }
  const placeholder = control.getAttribute?.("placeholder");
  if (placeholder) return placeholder.trim();
  return "";
}

function getElementLabel(target) {
  if (!target) return "element";
  const tagName = target.tagName ? target.tagName.toLowerCase() : "";
  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    const controlLabel = getLabelForControl(target);
    if (controlLabel) return controlLabel;
  }
  const aria = target.getAttribute?.("aria-label");
  const alt = target.getAttribute?.("alt");
  const text = target.innerText?.trim();
  const label = aria || alt || text;
  if (label) {
    return label.length > 80 ? label.slice(0, 77) + "..." : label;
  }
  return tagName || "element";
}

function sendAction(action, title, url) {
  if (!isRecording) return;
  if (!chrome?.runtime?.id) return;
  chrome.runtime
    .sendMessage({
      type: "user-action",
      action,
      title,
      url,
      ts: Date.now()
    })
    .catch((error) => {
      if (String(error).includes("Extension context invalidated")) {
        isRecording = false;
        detachListeners();
      }
    });
}

function handleClick(event) {
  const target = event.target;
  const tagName = target?.tagName?.toLowerCase?.() || "";
  const label = getElementLabel(target);
  const prefix = tagName === "input" || tagName === "textarea" || tagName === "select"
    ? "Focus"
    : "Click";
  sendAction("click", `${prefix} ${label}`, location.href);
}

function handleUrlChange() {
  const nextUrl = location.href;
  if (nextUrl === lastUrl) return;
  lastUrl = nextUrl;
  sendAction("navigate", `Go to ${nextUrl}`, nextUrl);
}

function attachListeners() {
  if (listenersAttached) return;
  document.addEventListener("click", handleClick, true);
  window.addEventListener("popstate", handleUrlChange);
  window.addEventListener("hashchange", handleUrlChange);

  const pushState = history.pushState;
  history.pushState = function (...args) {
    pushState.apply(this, args);
    setTimeout(handleUrlChange, 0);
  };

  const replaceState = history.replaceState;
  history.replaceState = function (...args) {
    replaceState.apply(this, args);
    setTimeout(handleUrlChange, 0);
  };

  listenersAttached = true;
}

function detachListeners() {
  if (!listenersAttached) return;
  document.removeEventListener("click", handleClick, true);
  window.removeEventListener("popstate", handleUrlChange);
  window.removeEventListener("hashchange", handleUrlChange);
  listenersAttached = false;
}

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "recording-started") {
      isRecording = true;
      lastUrl = location.href;
      attachListeners();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === "recording-stopped") {
      isRecording = false;
      detachListeners();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === "get-content-state") {
      sendResponse({ recording: isRecording });
      return true;
    }
    return false;
  });

  chrome.runtime.sendMessage({ type: "content-script-ready", url: location.href });
})();
