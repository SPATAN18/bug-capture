const startBtn = document.getElementById("startBtn");
const statusEl = document.getElementById("status");

startBtn.addEventListener("click", async () => {
  startBtn.disabled = true;
  statusEl.textContent = "Starting recording...";

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      statusEl.textContent = "No active tab found.";
      startBtn.disabled = false;
      return;
    }

    try {
      await chrome.sidePanel.setOptions({
        tabId: tab.id,
        path: "sidepanel.html",
        enabled: true
      });
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch (error) {
      console.warn("Side panel open failed", error);
    }

    const response = await chrome.runtime.sendMessage({
      type: "start-recording",
      tabId: tab.id
    });
    if (response?.ok) {
      statusEl.textContent = "Recording started. Side panel opened.";
      window.close();
    } else {
      statusEl.textContent = response?.error || "Failed to start recording.";
      startBtn.disabled = false;
    }
  } catch (error) {
    statusEl.textContent = "Error starting recording.";
    startBtn.disabled = false;
  }
});
