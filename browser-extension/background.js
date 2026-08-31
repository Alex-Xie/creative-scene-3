/* global chrome */

function allowedBridgeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port === "4319" && url.pathname.startsWith("/api/browser-handoffs/");
  } catch {
    return false;
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.url?.startsWith("https://higgsfield.ai/ai/image")) {
    sendResponse({ ok: false, error: "不允许的桥接请求" });
    return false;
  }
  if (message?.action === "trusted-click") {
    const tabId = sender.tab?.id;
    const x = Number(message.x);
    const y = Number(message.y);
    if (!Number.isInteger(tabId) || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      sendResponse({ ok: false, error: "生成按钮坐标无效" });
      return false;
    }
    const target = { tabId };
    (async () => {
      await chrome.debugger.attach(target, "1.3");
      try {
        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      } finally {
        await chrome.debugger.detach(target).catch(() => {});
      }
      return { ok: true };
    })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (!allowedBridgeUrl(message?.url)) {
    sendResponse({ ok: false, error: "不允许的桥接请求" });
    return false;
  }
  (async () => {
    const options = {
      method: message.method || "GET",
      headers: { "X-Creative-OS-Bridge": String(message.token || "") },
    };
    if (message.body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(message.body);
    }
    const response = await fetch(message.url, options);
    if (!response.ok) {
      const error = await response.text();
      throw new Error(error || `Creative OS 返回 HTTP ${response.status}`);
    }
    if (message.binary) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { ok: true, base64: bytesToBase64(bytes), mimeType: response.headers.get("content-type") || "application/octet-stream" };
    }
    return { ok: true, data: await response.json() };
  })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
  return true;
});
