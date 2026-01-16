async function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

async function processImage({ dataUrl, maxWidth, quality, format }) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);

  const scale = Math.min(1, maxWidth / bitmap.width);
  const targetWidth = Math.max(1, Math.round(bitmap.width * scale));
  const targetHeight = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = new OffscreenCanvas(targetWidth, targetHeight);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

  const outBlob = await canvas.convertToBlob({ type: format, quality });
  const outDataUrl = await blobToDataUrl(outBlob);

  bitmap.close();
  return outDataUrl;
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type !== "process-image") return;

  const { requestId, payload } = message;
  processImage(payload)
    .then((dataUrl) => {
      chrome.runtime.sendMessage({
        type: "processed-image",
        requestId,
        dataUrl
      });
    })
    .catch((error) => {
      chrome.runtime.sendMessage({
        type: "processed-image",
        requestId,
        error: error?.message || "Image processing failed"
      });
    });
});
