import { spawn } from "node:child_process";

const api = spawn(process.execPath, ["--experimental-strip-types", "server/index.ts"], {
  stdio: "inherit",
  env: { ...process.env, PORT: "3001", SERVE_STATIC: "0" },
});

const web = spawn(process.execPath, ["./node_modules/vite/bin/vite.js", "--host", "0.0.0.0", "--port", "3000"], {
  stdio: "inherit",
});

function shutdown() {
  api.kill("SIGTERM");
  web.kill("SIGTERM");
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
api.on("exit", (code) => {
  if (code) process.exit(code);
});
web.on("exit", (code) => {
  if (code) process.exit(code ?? 0);
});
