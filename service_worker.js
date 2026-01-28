let recording = false;
let recordingTabId = null;
let recordingWindowId = null;
let steps = [];
let stepCounter = 0;
let captureQueue = Promise.resolve();
let pendingNavigationUrl = null;
let lastRecordedUrl = null;
const pendingImageRequests = new Map();
let lastCaptureAt = 0;
const CAPTURE_MIN_INTERVAL_MS = 1000;

function isRestrictedUrl(url) {
  if (!url) return true;
  return (
    url.startsWith("chrome://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("edge://") ||
    url.startsWith("about:") ||
    url.startsWith("chrome-untrusted://") ||
    url.startsWith("view-source:")
  );
}

function getState() {
  return {
    recording,
    steps
  };
}

function broadcastState() {
  chrome.runtime
    .sendMessage({ type: "state-update", state: getState() })
    .catch((error) => {
      if (!String(error).includes("Receiving end does not exist")) {
        console.warn("State broadcast failed", error);
      }
    });
}

async function ensureOffscreenDocument() {
  const hasDoc = await chrome.offscreen.hasDocument();
  if (hasDoc) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["BLOBS"],
    justification: "Resize and encode screenshots for export."
  });
}

async function processImage(dataUrl) {
  await ensureOffscreenDocument();
  const requestId = crypto.randomUUID();

  const resultPromise = new Promise((resolve, reject) => {
    pendingImageRequests.set(requestId, { resolve, reject });
  });

  try {
    await chrome.runtime.sendMessage({
      type: "process-image",
      requestId,
      payload: {
        dataUrl,
        maxWidth: 1280,
        quality: 0.75,
        format: "image/webp"
      }
    });
  } catch (error) {
    pendingImageRequests.delete(requestId);
    throw error;
  }

  return resultPromise;
}

async function captureVisibleTab() {
  const tab = await chrome.tabs.get(recordingTabId);
  if (!tab?.active) {
    throw new Error("Recording tab must be active to capture a screenshot.");
  }
  return chrome.tabs.captureVisibleTab(recordingWindowId, { format: "png" });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueCapture(task) {
  captureQueue = captureQueue
    .then(async () => {
      const now = Date.now();
      const delta = now - lastCaptureAt;
      if (delta < CAPTURE_MIN_INTERVAL_MS) {
        await wait(CAPTURE_MIN_INTERVAL_MS - delta);
      }
      await task();
      lastCaptureAt = Date.now();
    })
    .catch((error) => {
      console.warn("Capture failed", error);
    });
  return captureQueue;
}

async function addStep({ title, url }) {
  const ts = Date.now();
  const rawDataUrl = await captureVisibleTab();
  const imageDataUrl = await processImage(rawDataUrl);

  steps = [
    ...steps,
    {
      id: ++stepCounter,
      title,
      url,
      ts,
      imageDataUrl
    }
  ];
  lastRecordedUrl = url || lastRecordedUrl;
  broadcastState();
}

async function startRecording(tabIdOverride) {
  if (recording) return { ok: true };

  let tab = null;
  if (tabIdOverride) {
    tab = await chrome.tabs.get(tabIdOverride);
  } else {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = activeTab || null;
  }

  if (!tab?.id) {
    return { ok: false, error: "No active tab found." };
  }

  if (isRestrictedUrl(tab.url)) {
    return { ok: false, error: "Recording not supported on this page. Open a regular website tab." };
  }

  const injected = await injectContentScript(tab.id);
  if (!injected) {
    return { ok: false, error: "Cannot inject content script on this page." };
  }

  recording = true;
  recordingTabId = tab.id;
  recordingWindowId = tab.windowId;
  steps = [];
  stepCounter = 0;
  pendingNavigationUrl = null;
  lastRecordedUrl = tab.url || null;

  await chrome.sidePanel.setOptions({
    tabId: recordingTabId,
    path: "sidepanel.html",
    enabled: true
  });
  try {
    await chrome.tabs.sendMessage(recordingTabId, { type: "recording-started" });
  } catch (error) {
    console.warn("Content script not ready", error);
  }

  enqueueCapture(() =>
    addStep({
      title: `Open ${tab.url || "current page"}`,
      url: tab.url || ""
    })
  );

  broadcastState();
  return { ok: true };
}

async function stopRecording(titleOverrides) {
  if (!recording) return { ok: true };
  recording = false;

  if (recordingTabId) {
    try {
      await chrome.tabs.sendMessage(recordingTabId, { type: "recording-stopped" });
    } catch (error) {
      console.warn("Failed to notify content script", error);
    }
  }

  const exportSteps = steps.map((step) => {
    const overrideTitle = titleOverrides?.[String(step.id)];
    if (overrideTitle) {
      return { ...step, title: String(overrideTitle) };
    }
    return step;
  });

  broadcastState();

  recordingTabId = null;
  recordingWindowId = null;
  pendingNavigationUrl = null;

  if (exportSteps.length) {
    await exportHtml(exportSteps);
  }

  return { ok: true };
}

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content_script.js"]
    });
    return true;
  } catch (error) {
    if (!String(error).includes("Cannot access")) {
      console.warn("Script injection failed", error);
    }
    return false;
  }
}

async function exportHtml(exportSteps) {
  const title = "Bug Capture Guide";

  const exportCss = `
    body {
      font-family: "Source Sans 3", "Segoe UI", sans-serif;
      margin: 32px;
      color: #1e1c19;
      background: #faf7f1;
    }
    h1 {
      margin-bottom: 24px;
    }
    ol {
      padding-left: 20px;
      display: grid;
      gap: 24px;
      list-style: none;
      counter-reset: step-counter;
    }
    .step {
      background: #fff;
      border: 1px solid #e4dccd;
      border-radius: 12px;
      padding: 16px;
      cursor: grab;
    }
    .step:active {
      cursor: grabbing;
    }
    .step.dragging {
      opacity: 0.5;
    }
    .step.drag-over {
      border-color: #c4a87c;
      box-shadow: 0 0 0 2px rgba(196, 168, 124, 0.3);
    }
    .step-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .drag-handle {
      cursor: grab;
      color: #a09080;
      font-size: 16px;
      padding: 4px;
      user-select: none;
    }
    .drag-handle:hover {
      color: #6a645c;
    }
    .step-number {
      color: #6a645c;
      font-weight: 600;
      font-size: 18px;
      white-space: nowrap;
    }
    .step-title {
      flex: 1;
      font-size: 18px;
      font-weight: 600;
      font-family: inherit;
      padding: 4px 8px;
      border: 1px solid #e4dccd;
      border-radius: 4px;
      background: #fff;
      color: #1e1c19;
    }
    .step-title:hover {
      border-color: #c4a87c;
    }
    .step-title:focus {
      outline: none;
      border-color: #c4a87c;
      box-shadow: 0 0 0 2px rgba(196, 168, 124, 0.2);
    }
    .delete-btn {
      background: #fee2e2;
      color: #dc2626;
      border: 1px solid #fecaca;
      border-radius: 6px;
      width: 28px;
      height: 28px;
      font-size: 18px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .delete-btn:hover {
      background: #fecaca;
      border-color: #f87171;
    }
    .meta {
      color: #6a645c;
      font-size: 12px;
      margin-bottom: 8px;
    }
    img {
      width: 100%;
      max-width: 900px;
      border-radius: 10px;
      border: 1px solid #ece3d3;
    }
    .empty-message {
      text-align: center;
      color: #6a645c;
      padding: 40px;
      font-style: italic;
    }
  `;

  const exportJs = `
    function renumberSteps() {
      document.querySelectorAll('.step').forEach((step, index) => {
        const numberSpan = step.querySelector('.step-number');
        if (numberSpan) numberSpan.textContent = 'Step ' + (index + 1) + ':';
      });
    }

    function checkEmpty() {
      const list = document.getElementById('steps-list');
      if (list && list.children.length === 0) {
        list.innerHTML = '<li class="empty-message">All steps have been deleted.</li>';
      }
    }

    document.querySelectorAll('.delete-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const step = btn.closest('.step');
        if (!step) return;
        if (confirm('Delete this step?')) {
          step.remove();
          renumberSteps();
          checkEmpty();
        }
      });
    });

    document.querySelectorAll('.step-title').forEach(input => {
      input.addEventListener('change', () => {
        const step = input.closest('.step');
        const img = step?.querySelector('img');
        if (img) img.alt = input.value;
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        }
      });
    });

    let draggedItem = null;

    document.querySelectorAll('.step').forEach(step => {
      step.addEventListener('dragstart', (e) => {
        draggedItem = step;
        step.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });

      step.addEventListener('dragend', () => {
        step.classList.remove('dragging');
        document.querySelectorAll('.step').forEach(s => s.classList.remove('drag-over'));
        draggedItem = null;
        renumberSteps();
      });

      step.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (step !== draggedItem) {
          step.classList.add('drag-over');
        }
      });

      step.addEventListener('dragleave', () => {
        step.classList.remove('drag-over');
      });

      step.addEventListener('drop', (e) => {
        e.preventDefault();
        step.classList.remove('drag-over');
        if (step !== draggedItem && draggedItem) {
          const list = document.getElementById('steps-list');
          const items = Array.from(list.children);
          const draggedIdx = items.indexOf(draggedItem);
          const targetIdx = items.indexOf(step);
          if (draggedIdx < targetIdx) {
            step.after(draggedItem);
          } else {
            step.before(draggedItem);
          }
        }
      });
    });
  `;

  const listItems = exportSteps
    .map((step, index) => {
      const safeTitle = step.title.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      return `
      <li class="step" draggable="true">
        <div class="step-header">
          <span class="drag-handle" title="Drag to reorder">&#9776;</span>
          <span class="step-number">Step ${index + 1}:</span>
          <input type="text" class="step-title" value="${safeTitle}" title="Click to edit">
          <button class="delete-btn" type="button" title="Delete step">&times;</button>
        </div>
        <p class="meta">${new Date(step.ts).toLocaleString()}</p>
        <img src="${step.imageDataUrl}" alt="${safeTitle}">
      </li>`;
    })
    .join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>${exportCss}</style>
</head>
<body>
  <h1>${title}</h1>
  <ol id="steps-list">${listItems}
  </ol>
  <script>${exportJs}</script>
</body>
</html>`;

  const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  const filename = `bug-capture-${new Date().toISOString().replace(/[:.]/g, "-")}.html`;

  await chrome.downloads.download({
    url,
    filename,
    saveAs: true
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "start-recording") {
    startRecording(message.tabId).then(sendResponse);
    return true;
  }

  if (message.type === "stop-recording") {
    stopRecording(message.titleOverrides).then(sendResponse);
    return true;
  }

  if (message.type === "get-state") {
    sendResponse({ state: getState() });
    return true;
  }

  if (message.type === "delete-step") {
    if (message.stepId != null) {
      steps = steps.filter((s) => s.id !== message.stepId);
      broadcastState();
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "reorder-steps") {
    if (Array.isArray(message.order)) {
      const stepMap = new Map(steps.map(s => [s.id, s]));
      const reordered = message.order
        .map(id => stepMap.get(id))
        .filter(Boolean);
      if (reordered.length === steps.length) {
        steps = reordered;
        broadcastState();
      }
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "user-action") {
    if (!recording || sender.tab?.id !== recordingTabId) return false;

    if (message.action === "navigate" && message.url === lastRecordedUrl) {
      return false;
    }

    enqueueCapture(() => addStep({ title: message.title, url: message.url }));
    return false;
  }

  if (message.type === "content-script-ready") {
    if (recording && sender.tab?.id === recordingTabId) {
      chrome.tabs
        .sendMessage(recordingTabId, { type: "recording-started" })
        .catch((error) => {
          console.warn("Content script not ready", error);
        });
    }
    return false;
  }

  if (message.type === "processed-image") {
    const pending = pendingImageRequests.get(message.requestId);
    if (pending) {
      pendingImageRequests.delete(message.requestId);
      if (message.error) {
        pending.reject(new Error(message.error));
      } else {
        pending.resolve(message.dataUrl);
      }
    }
    return false;
  }

  return false;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!recording || tabId !== recordingTabId) return;

  if (changeInfo.url) {
    pendingNavigationUrl = changeInfo.url;
  }

  if (changeInfo.status === "complete") {
    injectContentScript(tabId);

    if (pendingNavigationUrl) {
      const url = pendingNavigationUrl;
      pendingNavigationUrl = null;

      if (url !== lastRecordedUrl) {
        enqueueCapture(() => addStep({ title: `Go to ${url}`, url }));
      }
    }
  }
});
