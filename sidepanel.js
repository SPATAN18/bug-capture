const statusEl = document.getElementById("status");
const stepsEl = document.getElementById("steps");
const stopBtn = document.getElementById("stopBtn");

stopBtn.addEventListener("click", async () => {
  stopBtn.disabled = true;
  statusEl.textContent = "Stopping...";
  await chrome.runtime.sendMessage({ type: "stop-recording" });
});

function renderSteps(steps) {
  stepsEl.innerHTML = "";
  steps.forEach((step) => {
    const li = document.createElement("li");
    li.className = "step-item";

    const title = document.createElement("div");
    title.className = "step-title";
    title.textContent = step.title;

    const meta = document.createElement("div");
    meta.className = "step-meta";
    meta.textContent = new Date(step.ts).toLocaleTimeString();

    if (step.imageDataUrl) {
      const image = document.createElement("img");
      image.src = step.imageDataUrl;
      image.alt = step.title;
      image.style.width = "100%";
      image.style.borderRadius = "6px";
      image.style.border = "1px solid #f0dfc5";
      image.style.marginTop = "6px";
      li.append(title, meta, image);
    } else {
      li.append(title, meta);
    }
    stepsEl.appendChild(li);
  });
}

function updateState(state) {
  if (!state) return;
  statusEl.textContent = state.recording ? "Recording" : "Idle";
  stopBtn.disabled = !state.recording;
  renderSteps(state.steps || []);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "state-update") {
    updateState(message.state);
  }
});

chrome.runtime.sendMessage({ type: "get-state" }).then((response) => {
  updateState(response?.state);
});
