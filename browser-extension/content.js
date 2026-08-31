/* global chrome */

(async () => {
  const BRIDGE_BUILD = "1.1.2";
  const hashMatch = location.hash.match(/(?:^#|&)creative-os=([^&]+)/);
  if (!hashMatch) return;

  function decodeBridgePayload(value) {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    return JSON.parse(decodeURIComponent(escape(atob(padded))));
  }

  function showStatus(message, tone = "working") {
    let box = document.getElementById("creative-os-higgsfield-bridge");
    if (!box) {
      box = document.createElement("div");
      box.id = "creative-os-higgsfield-bridge";
      Object.assign(box.style, {
        position: "fixed", right: "18px", top: "18px", zIndex: "2147483647",
        maxWidth: "360px", padding: "13px 16px", borderRadius: "14px",
        background: "rgba(20,20,22,.94)", color: "#fff", font: "12px/1.55 -apple-system,BlinkMacSystemFont,sans-serif",
        border: "1px solid rgba(255,255,255,.14)", boxShadow: "0 12px 40px rgba(0,0,0,.35)",
      });
      document.documentElement.appendChild(box);
    }
    box.style.borderColor = tone === "error" ? "rgba(255,69,58,.7)" : tone === "done" ? "rgba(48,209,88,.65)" : "rgba(190,255,0,.55)";
    box.textContent = `Creative OS v${BRIDGE_BUILD} · ${message}`;
  }

  function visible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
  }

  async function waitFor(getter, timeout = 30000, label = "页面控件") {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const result = getter();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    throw new Error(`${label}加载超时`);
  }

  async function bridgeRequest(url, token, options = {}) {
    const response = await chrome.runtime.sendMessage({ url, token, ...options });
    if (!response?.ok) throw new Error(response?.error || "浏览器伴侣无法连接 Creative OS");
    return response;
  }

  async function trustedClick(element) {
    element.scrollIntoView({ block: "center", inline: "center" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const rect = element.getBoundingClientRect();
    const response = await chrome.runtime.sendMessage({
      action: "trusted-click",
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    if (!response?.ok) throw new Error(response?.error || "Chrome 无法真实点击生成按钮");
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function findButton(predicate) {
    return [...document.querySelectorAll("button")].filter(visible).find((button) => predicate(normalizeText(button.textContent), button));
  }

  async function chooseButtonValue(currentPattern, target) {
    const current = findButton((text) => currentPattern.test(text));
    if (!current) throw new Error(`找不到 ${target} 参数按钮`);
    if (normalizeText(current.textContent).toLowerCase() === target.toLowerCase()) return;
    current.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const option = await waitFor(() => [...document.querySelectorAll('[role="option"],[role="menuitem"],button')]
      .filter(visible)
      .find((element) => normalizeText(element.textContent).toLowerCase() === target.toLowerCase()), 8000, `${target} 选项`);
    option.click();
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  async function setPrompt(editor, prompt) {
    const expected = normalizeText(prompt);
    if (normalizeText(editor.textContent) === expected) return;
    const selectEditorContents = () => {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      editor.focus();
      selectEditorContents();
      document.execCommand("insertText", false, prompt);
      await new Promise((resolve) => setTimeout(resolve, 650));
      if (normalizeText(editor.textContent) === expected) return;

      editor.focus();
      selectEditorContents();
      document.execCommand("delete", false);
      selectEditorContents();
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", prompt);
      editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
      await new Promise((resolve) => setTimeout(resolve, 650));
      if (normalizeText(editor.textContent) === expected) return;
    }
    throw new Error("提示词写入后未被 Higgsfield 接收");
  }

  function collectResultUrls() {
    const urls = new Set();
    for (const image of document.querySelectorAll("img[data-asset-preview]")) {
      const asset = image.closest("[data-asset-id]");
      if (!asset || asset.getAttribute("data-asset-status") !== "completed" || asset.getAttribute("data-job-status") !== "completed") continue;
      for (const value of [image.currentSrc, image.src]) {
        if (!/^https:\/\//i.test(value || "")) continue;
        try {
          const proxy = new URL(value);
          const original = proxy.hostname === "images.higgs.ai" ? proxy.searchParams.get("url") : value;
          if (!original || !/\.cloudfront\.net\//i.test(original)) continue;
          urls.add(original.replace(/_min\.webp(?:\?.*)?$/i, ".png"));
        } catch {
          // Ignore incomplete image URLs while the asset card is still rendering.
        }
      }
    }
    return [...urls];
  }

  function collectReferencePreviewUrls(root) {
    const urls = new Set();
    for (const image of root.querySelectorAll("img")) {
      for (const value of [image.currentSrc, image.src]) {
        if (value && (/^(blob:|data:image\/)/i.test(value) || /^https:\/\//i.test(value))) urls.add(value);
      }
    }
    for (const element of root.querySelectorAll("[style*='background-image']")) {
      const match = getComputedStyle(element).backgroundImage.match(/url\(["']?([^"')]+)["']?\)/i);
      if (match?.[1]) urls.add(match[1]);
    }
    return urls;
  }

  async function waitForNewResults(before, count) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + 20 * 60 * 1000;
      let observer;
      let interval;
      const finish = (result, error) => {
        observer?.disconnect();
        clearInterval(interval);
        if (error) reject(error);
        else resolve(result);
      };
      const check = () => {
        const next = collectResultUrls().filter((url) => !before.has(url) && !/_resize\./i.test(url));
        if (next.length >= count) finish(next.slice(0, count));
        else if (Date.now() >= deadline) finish(null, new Error("等待 Higgsfield 结果超时；任务可能仍在网页队列中"));
      };
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "srcset", "style"] });
      interval = setInterval(check, 750);
      check();
    });
  }

  const bridge = decodeBridgePayload(hashMatch[1]);
  if (bridge.core !== "http://127.0.0.1:4319" || !bridge.projectId || !bridge.jobId || !bridge.token) return;
  const runKey = `creative-os-higgsfield:${bridge.jobId}`;
  if (sessionStorage.getItem(runKey) === "running" || sessionStorage.getItem(runKey) === "completed") return;
  sessionStorage.setItem(runKey, "running");

  const manifestUrl = `${bridge.core}/api/browser-handoffs/${encodeURIComponent(bridge.projectId)}/${encodeURIComponent(bridge.jobId)}`;
  try {
    showStatus("正在读取任务…");
    const manifest = (await bridgeRequest(manifestUrl, bridge.token)).data;
    await bridgeRequest(manifest.resultCallback, bridge.token, { method: "POST", body: { status: "preparing" } });

    const editor = await waitFor(() => [...document.querySelectorAll('[contenteditable="true"]')].find(visible), 30000, "Prompt 编辑器");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await setPrompt(editor, manifest.prompt);

    if (manifest.references.length) {
      showStatus(`正在上传 ${manifest.references.length} 张参考图…`);
      const input = await waitFor(() => document.querySelector('#image-form-reference')
        || [...document.querySelectorAll('input[type="file"]')].find((element) => !element.disabled), 30000, "参考图上传控件");
      // Higgsfield renders accepted reference thumbnails beside the upload trigger,
      // outside the hidden input's ancestor subtree.
      const previewRoot = input.closest("form") || input.parentElement || document;
      const previewsBefore = collectReferencePreviewUrls(previewRoot);
      const transfer = new DataTransfer();
      for (const reference of manifest.references) {
        const binary = await bridgeRequest(reference.url, bridge.token, { binary: true });
        const raw = atob(binary.base64);
        const bytes = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
        transfer.items.add(new File([bytes], reference.name, { type: binary.mimeType || reference.mimeType || "image/png" }));
      }
      input.files = transfer.files;
      if (input.files.length !== manifest.references.length) throw new Error("参考图没有写入 Higgsfield 上传控件");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => {
        const freshPreviews = [...collectReferencePreviewUrls(previewRoot)].filter((url) => !previewsBefore.has(url));
        return freshPreviews.length >= manifest.references.length;
      }, 60000, "参考图预览");
      showStatus(`${manifest.references.length} 张参考图已被 Higgsfield 接收`);
    }

    showStatus("正在设置 Nano Banana Pro · 2K · Unlimited…");
    if (!findButton((text) => /Nano Banana Pro/i.test(text))) throw new Error("页面当前没有选中 Nano Banana Pro");
    await chooseButtonValue(/^(auto|\d+:\d+)$/i, manifest.aspectRatio);
    await chooseButtonValue(/^(1K|2K|4K)$/i, manifest.quality);
    let unlimited = await waitFor(() => [...document.querySelectorAll('[role="switch"]')].find(visible), 15000, "Unlimited 开关");
    if (unlimited.getAttribute("aria-checked") !== "true") unlimited.click();
    unlimited = await waitFor(() => [...document.querySelectorAll('[role="switch"]')]
      .filter(visible)
      .find((element) => element.getAttribute("aria-checked") === "true"), 15000, "Unlimited 开关确认");

    const quantityControl = findButton((text) => /\d+\/4/.test(text));
    if (quantityControl) {
      const current = Number(normalizeText(quantityControl.textContent).match(/(\d+)\/4/)?.[1] || 1);
      const increments = [...quantityControl.querySelectorAll("button")].filter((button) => /increment/i.test(button.getAttribute("aria-label") || ""));
      for (let index = current; index < manifest.count; index += 1) (increments[0] || findButton((text, button) => /increment/i.test(button.getAttribute("aria-label") || "")))?.click();
    }

    if (new URL(location.href).searchParams.get("creativeOsDryRun") === "1") {
      sessionStorage.setItem(runKey, "completed");
      showStatus("联调完成：参数与 Unlimited 已就绪，未提交生成", "done");
      return;
    }

    const baseline = new Set(collectResultUrls());
    const baselineAssetIds = new Set([...document.querySelectorAll("[data-asset-id]")]
      .map((element) => element.getAttribute("data-asset-id"))
      .filter(Boolean));
    const submit = await waitFor(() => {
      const stableSubmit = document.querySelector("#hf\\:image-form-submit");
      if (stableSubmit && visible(stableSubmit) && !stableSubmit.disabled) return stableSubmit;
      return [...document.querySelectorAll("button")]
        .filter((button) => visible(button) && !button.disabled)
        .filter((button) => {
        const text = normalizeText(button.textContent);
        const rect = button.getBoundingClientRect();
        return (/^Generate(?:\s|$)/i.test(text) || /^Unlimited(?:\s|$)/i.test(text)) && !/offer|discount/i.test(text) && rect.width >= 100 && rect.height >= 36;
      })
        .sort((left, right) => right.getBoundingClientRect().bottom - left.getBoundingClientRect().bottom)[0];
    }, 60000, "生成按钮");
    await trustedClick(submit);
    await waitFor(() => [...document.querySelectorAll("[data-asset-id]")]
      .some((element) => {
        const assetId = element.getAttribute("data-asset-id");
        return assetId && !baselineAssetIds.has(assetId);
      }), 60000, "Higgsfield 任务提交确认");
    await bridgeRequest(manifest.resultCallback, bridge.token, { method: "POST", body: { status: "submitted" } });
    showStatus("Unlimited 已提交，等待结果自动回填…");
    const resultUrls = await waitForNewResults(baseline, manifest.count);
    await bridgeRequest(manifest.resultCallback, bridge.token, { method: "POST", body: { status: "completed", resultUrls } });
    sessionStorage.setItem(runKey, "completed");
    showStatus("结果已下载并回填 Creative OS", "done");
  } catch (error) {
    sessionStorage.setItem(runKey, "failed");
    showStatus(String(error.message || error), "error");
    await bridgeRequest(manifestUrl, bridge.token, { method: "POST", body: { status: "failed", error: String(error.message || error) } }).catch(() => {});
  }
})();
