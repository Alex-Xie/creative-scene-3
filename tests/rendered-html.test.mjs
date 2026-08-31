import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("renders the Creative OS product shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /创意现场 3.0 · AI 影像生产工作台/);
  assert.match(html, /今天一起创作点什么/);
  assert.match(html, /描述你的创意、短片、广告或视觉实验/);
  assert.match(html, /新建项目/);
  assert.match(html, /资产库/);
  assert.match(html, /首页 Agent 大语言模型/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|Building your site/i);
});

test("ships the spatial creation entry points in order", async () => {
  const html = await (await render()).text();
  const labels = ["工作空间", "今天一起创作点什么", "品牌短片", "快速实验室", "项目", "资产库"];
  let cursor = -1;
  for (const label of labels) {
    const next = html.indexOf(label, cursor + 1);
    assert.ok(next > cursor, `${label} should appear after the previous status lane`);
    cursor = next;
  }
});
