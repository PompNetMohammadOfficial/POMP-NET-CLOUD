const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("POMP NET CLOUD core API and free/no-fake-deploy policy", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pompnet-cloud-"));
  const port = 32000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, NODE_ENV: "test", PORT: String(port), DATA_DIR: dataDir, SESSION_SECRET: "test-secret-at-least-thirty-two-characters-long" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", chunk => logs += chunk.toString());
  child.stderr.on("data", chunk => logs += chunk.toString());

  async function waitForServer() {
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw new Error("Server exited: " + logs);
      try { const r = await fetch(base + "/api/health"); if (r.ok) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error("Server did not start: " + logs);
  }
  let cookie = "";
  async function request(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + url, { ...options, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const body = await response.json().catch(() => ({}));
    return { response, body };
  }

  try {
    await waitForServer();
    const health = await request("/api/health");
    assert.equal(health.body.ok, true);
    assert.equal(health.body.database, "connected");

    const caps = await request("/api/capabilities");
    assert.equal(caps.body.userAccess, "free_forever");
    assert.equal(caps.body.billing, false);
    assert.equal(caps.body.payments, false);

    const blockedOwnerSignup = await request("/api/auth/signup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bad Owner", email: "bad-owner@example.test", password: "a-very-long-test-password" })
    });
    assert.equal(blockedOwnerSignup.response.status, 403);

    const signup = await request("/api/auth/signup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Owner Test", email: "owner@example.test", ownerKey: "local-owner-setup-key", password: "a-very-long-test-password" })
    });
    assert.equal(signup.response.status, 201);
    assert.equal(signup.body.user.role, "owner");

    const project = await request("/api/projects", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test Project", description: "API test" })
    });
    assert.equal(project.response.status, 201);
    const projectId = project.body.project.id;

    const service = await request(`/api/projects/${projectId}/services`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Web", kind: "application" })
    });
    assert.equal(service.response.status, 201);

    const list = await request("/api/projects");
    assert.equal(list.body.projects.length, 1);
    assert.equal(list.body.projects[0].services.length, 1);

    const integration = await request("/api/integration/status");
    assert.equal(integration.body.connected, false);
    const deploy = await request(`/api/deploy/${service.body.service.id}`, { method: "POST" });
    assert.equal(deploy.response.status, 503);

    await request("/api/auth/logout", { method: "POST" });
    const afterLogout = await request("/api/projects");
    assert.equal(afterLogout.response.status, 401);

    const login = await request("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@example.test", password: "a-very-long-test-password" })
    });
    assert.equal(login.response.status, 200);
    assert.equal(login.body.user.email, "owner@example.test");
    const projectsAfterLogin = await request("/api/projects");
    assert.equal(projectsAfterLogin.response.status, 200);
    assert.equal(projectsAfterLogin.body.projects.length, 1);

    const memberSignup = await request("/api/auth/signup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Member Test", email: "member@example.test", password: "another-long-test-password" })
    });
    assert.equal(memberSignup.response.status, 201);
    assert.equal(memberSignup.body.user.role, "member");
    const memberProjects = await request("/api/projects");
    assert.equal(memberProjects.response.status, 200);
    assert.equal(memberProjects.body.projects.length, 0);
    const crossAccountDelete = await request(`/api/projects/${projectId}`, { method: "DELETE" });
    assert.equal(crossAccountDelete.response.status, 404);
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
