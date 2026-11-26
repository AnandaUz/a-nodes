import { rmSync, cpSync, copyFileSync, readFileSync, writeFileSync, existsSync } from "fs";
import { execSync } from "child_process";
import { join } from "path";

const projectName = process.env.PROJECT_NAME || "a-nodes";
const PROD_BASE_DIR = (process.env.PPROD_DIR || "A:/pProd").replace(/\\/g, "/");
const CONFIG_FILE = process.env.PROJECTS_CONFIG_FILE || `${PROD_BASE_DIR}/projects.json`;

if (!existsSync(CONFIG_FILE)) {
  throw new Error(`Central config not found: ${CONFIG_FILE}`);
}
const allProjects = JSON.parse(readFileSync(CONFIG_FILE, "utf-8"));
const projectConfig = allProjects[projectName];
if (!projectConfig) {
  throw new Error(`Project "${projectName}" not found in ${CONFIG_FILE}`);
}

const SERVER_PORT = String(projectConfig.serverPort);
const CLIENT_PORT = String(projectConfig.clientPort);

const DEPLOY = process.env.DEPLOY_TARGET_DIR || `${PROD_BASE_DIR}/${projectName}`;
const SOURCE = __dirname.replace(/\\/g, "/");
const PPROD_RUNNER = process.env.PPROD_START_RUNNER || `${PROD_BASE_DIR}/pProd_start.js`;

function stopCurrentProject() {
  if (existsSync(PPROD_RUNNER)) {
    execSync(`node "${PPROD_RUNNER}" --stop ${projectName}`, { stdio: "inherit" });
  } else {
    for (const port of [CLIENT_PORT, SERVER_PORT]) {
      try {
        execSync(
          `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"`,
          { stdio: "ignore" }
        );
      } catch {}
    }
  }
}

function startCurrentProject() {
  if (existsSync(PPROD_RUNNER)) {
    execSync(`node "${PPROD_RUNNER}" --start ${projectName}`, { stdio: "inherit" });
  }
}

console.log("Starting build client");
execSync("npm run build", {
  cwd: `${SOURCE}/client`,
  stdio: "inherit",
  env: { ...process.env, VITE_API_URL: `http://localhost:${SERVER_PORT}` },
});

console.log("Starting build server");
execSync("npm run build", { cwd: `${SOURCE}/server`, stdio: "inherit" });

console.log(`Stopping old processes for ${projectName} (Client: ${CLIENT_PORT}, Server: ${SERVER_PORT})...`);
stopCurrentProject();

console.log("Starting removing old client");
rmSync(`${DEPLOY}/client`, { recursive: true, force: true });
console.log("Starting copying new client");
cpSync(`${SOURCE}/client/dist`, `${DEPLOY}/client`, { recursive: true });

console.log("Starting removing old server");
rmSync(`${DEPLOY}/server`, { recursive: true, force: true });
console.log("Starting copying new server");
cpSync(`${SOURCE}/server/dist`, `${DEPLOY}/server`, { recursive: true });
console.log("Starting copying package.json");
copyFileSync(`${SOURCE}/server/package.json`, `${DEPLOY}/server/package.json`);
copyFileSync(`${SOURCE}/.env`, `${DEPLOY}/server/.env`);

// заменяю порт для локалки
const envPath = `${DEPLOY}/server/.env`;
let envContent = readFileSync(envPath, "utf-8");
envContent = envContent.replace(/^PORT=.*/m, `PORT=${SERVER_PORT}`);
envContent = envContent.replace(
  /^CLIENT_URL=.*/m,
  `CLIENT_URL=http://localhost:${CLIENT_PORT}`,
);
writeFileSync(envPath, envContent);

// установка зависимостей
console.log("Starting installing dependencies");
execSync("npm install --omit=dev --loglevel=error", {
  cwd: join(DEPLOY, "server"),
  stdio: "inherit",
});

console.log(`Starting ${projectName} (Client: ${CLIENT_PORT}, Server: ${SERVER_PORT})...`);
startCurrentProject();

console.log("Waiting for backend server to become ready...");
async function waitForBackend(port: string, maxWaitMs = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`http://localhost:${port}/health`);
      if (res.ok) {
        const json = (await res.json()) as { status?: string; db?: string };
        if (json.status === "ok" && json.db === "connected") return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function run() {
  const ready = await waitForBackend(SERVER_PORT);
  if (!ready) {
    console.warn(`[deploy] Warning: Backend on port ${SERVER_PORT} did not report healthy status within timeout.`);
  }

  console.log(`

!!! Deployment finished successfully on http://localhost:${CLIENT_PORT} !!!

`);
}

run().catch((err) => {
  console.error("[deploy] Execution failed:", err);
  process.exit(1);
});
