const statusEl = document.getElementById("status");
const stepsEl = document.getElementById("steps");
const stopBtn = document.getElementById("stopBtn");

// Track rendered step IDs to avoid re-rendering existing steps
let renderedStepIds = new Set();

stopBtn.addEventListener("click", async () => {
  stopBtn.disabled = true;
  statusEl.textContent = "Stopping...";

  // Collect all current titles from the DOM before stopping
  const titleOverrides = {};
  const stepItems = stepsEl.querySelectorAll(".step-item");
  
  stepItems.forEach((li) => {
    const stepId = parseInt(li.dataset.stepId, 10);
    const input = li.querySelector(".step-title-input");
    if (input && !isNaN(stepId)) {
      const title = input.value.trim();
      if (title) {
        titleOverrides[stepId] = title;
      }
    }
  });

  // Send stop-recording with all title overrides included
  await chrome.runtime.sendMessage({ 
    type: "stop-recording",
    titleOverrides
  });
});

let draggedItem = null;

function createStepElement(step) {
  const li = document.createElement("li");
  li.className = "step-item";
  li.dataset.stepId = String(step.id);
  li.draggable = true;

  const header = document.createElement("div");
  header.className = "step-header";

  const dragHandle = document.createElement("span");
  dragHandle.className = "drag-handle";
  dragHandle.textContent = "☰";
  dragHandle.title = "Drag to reorder";

  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "step-title-input";
  titleInput.value = step.title;
  titleInput.title = "Click to edit step name";

  const deleteBtn = document.createElement("button");
  deleteBtn.className = "step-delete-btn";
  deleteBtn.type = "button";
  deleteBtn.title = "Delete step";
  deleteBtn.textContent = "×";

  header.appendChild(dragHandle);
  header.appendChild(titleInput);
  header.appendChild(deleteBtn);

  const meta = document.createElement("div");
  meta.className = "step-meta";
  meta.textContent = new Date(step.ts).toLocaleTimeString();

  li.appendChild(header);
  li.appendChild(meta);

  if (step.imageDataUrl) {
    const image = document.createElement("img");
    image.src = step.imageDataUrl;
    image.alt = step.title;
    image.className = "step-image";
    li.appendChild(image);
  }

  // Delete step
  deleteBtn.addEventListener("click", () => {
    if (confirm("Delete this step?")) {
      chrome.runtime.sendMessage({ type: "delete-step", stepId: step.id });
    }
  });

  // Drag and drop events
  li.addEventListener("dragstart", (e) => {
    draggedItem = li;
    li.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
  });

  li.addEventListener("dragend", () => {
    li.classList.remove("dragging");
    stepsEl.querySelectorAll(".step-item").forEach(s => s.classList.remove("drag-over"));
    draggedItem = null;
    // Send new order to service worker
    const newOrder = Array.from(stepsEl.querySelectorAll(".step-item")).map(
      item => parseInt(item.dataset.stepId, 10)
    );
    chrome.runtime.sendMessage({ type: "reorder-steps", order: newOrder });
  });

  li.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (li !== draggedItem) {
      li.classList.add("drag-over");
    }
  });

  li.addEventListener("dragleave", () => {
    li.classList.remove("drag-over");
  });

  li.addEventListener("drop", (e) => {
    e.preventDefault();
    li.classList.remove("drag-over");
    if (li !== draggedItem && draggedItem) {
      const items = Array.from(stepsEl.querySelectorAll(".step-item"));
      const draggedIdx = items.indexOf(draggedItem);
      const targetIdx = items.indexOf(li);
      if (draggedIdx < targetIdx) {
        li.after(draggedItem);
      } else {
        li.before(draggedItem);
      }
    }
  });

  return li;
}

function renderSteps(steps) {
  const currentStepIds = new Set(steps.map((s) => s.id));

  // Remove deleted steps from DOM
  stepsEl.querySelectorAll(".step-item").forEach((li) => {
    const stepId = parseInt(li.dataset.stepId, 10);
    if (!currentStepIds.has(stepId)) {
      li.remove();
      renderedStepIds.delete(stepId);
    }
  });

  // Add new steps (append only, don't re-render existing)
  steps.forEach((step) => {
    if (!renderedStepIds.has(step.id)) {
      const li = createStepElement(step);
      stepsEl.appendChild(li);
      renderedStepIds.add(step.id);
    }
  });
}

function updateState(state) {
  if (!state) return;
  statusEl.textContent = state.recording ? "Recording" : "Idle";
  stopBtn.disabled = !state.recording;

  // Reset rendered steps when not recording (new session)
  if (!state.recording && (!state.steps || state.steps.length === 0)) {
    stepsEl.innerHTML = "";
    renderedStepIds = new Set();
  } else {
    renderSteps(state.steps || []);
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "state-update") {
    updateState(message.state);
  }
});

chrome.runtime.sendMessage({ type: "get-state" }).then((response) => {
  updateState(response?.state);
});
