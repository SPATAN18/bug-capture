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

async function stopRecording() {
  if (!recording) return { ok: true };
  recording = false;

  if (recordingTabId) {
    try {
      await chrome.tabs.sendMessage(recordingTabId, { type: "recording-stopped" });
    } catch (error) {
      console.warn("Failed to notify content script", error);
    }
  }

  const exportSteps = [...steps];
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
  const listItems = exportSteps
    .map((step, index) => {
      const safeTitle = step.title.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `\n      <li class="step">\n        <h2>Step ${index + 1}: ${safeTitle}</h2>\n        <p class="meta">${new Date(step.ts).toLocaleString()}</p>\n        <img src="${step.imageDataUrl}" alt="${safeTitle}" />\n      </li>`;
    })
    .join("");

  const html = `<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${title}</title>\n  <style>\n    body { font-family: "Source Sans 3", "Segoe UI", sans-serif; margin: 32px; color: #1e1c19; background: #faf7f1; }\n    h1 { margin-bottom: 24px; }\n    ol { padding-left: 20px; display: grid; gap: 24px; }\n    .step { list-style: decimal; background: #fff; border: 1px solid #e4dccd; border-radius: 12px; padding: 16px; }\n    .meta { color: #6a645c; font-size: 12px; margin-top: 4px; }\n    img { width: 100%; max-width: 900px; border-radius: 10px; border: 1px solid #ece3d3; margin-top: 12px; }\n  </style>\n</head>\n<body>\n  <h1>${title}</h1>\n  <ol>${listItems}\n  </ol>\n</body>\n</html>`;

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
    stopRecording().then(sendResponse);
    return true;
  }

  if (message.type === "get-state") {
    sendResponse({ state: getState() });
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
