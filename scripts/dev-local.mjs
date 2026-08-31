import { spawn } from "node:child_process";

const children = [];

function launch(command, args, label, env = process.env) {
  const child = spawn(command, args, { stdio: "inherit", env });
  children.push(child);
  child.on("exit", (code, signal) => {
    if (signal) return;
    if (code && code !== 0) {
      process.stderr.write(label + " exited with code " + code + "\n");
      shutdown(code);
    }
  });
  return child;
}

function shutdown(code = 0) {
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 100).unref();
}

launch(process.execPath, ["local-core/v2-server.mjs"], "local core", {
  ...process.env,
  CREATIVE_OS_PORT: process.env.CREATIVE_OS_PORT || "4319",
  CREATIVE_OS_HOST: process.env.CREATIVE_OS_HOST || "127.0.0.1",
});
launch("npm", ["run", "dev"], "web app", {
  ...process.env,
  WRANGLER_LOG_PATH: ".wrangler/wrangler.log",
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
