require("dotenv").config();
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { RailwayClient } = require("./railway-client");
const railway = new RailwayClient();

const app = express();
const PORT = Number(process.env.PORT || 3000);
if (process.env.NODE_ENV === "production" && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  throw new Error("SESSION_SECRET must be set to at least 32 characters in production.");
}
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, "pompnet-cloud.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'member',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS projects (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 region TEXT NOT NULL DEFAULT 'eu-west',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS services (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'application',
 status TEXT NOT NULL DEFAULT 'not_deployed',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
for (const column of ["railway_project_id", "railway_environment_id"]) {
 const columns = db.pragma("table_info(projects)").map(c => c.name);
 if (!columns.includes(column)) db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT`);
}
for (const column of ["railway_service_id", "railway_environment_id", "source_repo"]) {
 const columns = db.pragma("table_info(services)").map(c => c.name);
 if (!columns.includes(column)) db.exec(`ALTER TABLE services ADD COLUMN ${column} TEXT`);
}


app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(express.urlencoded({ extended: false, limit: "16kb" }));
app.use(session({
 secret: process.env.SESSION_SECRET || "development-only-change-this-secret",
 name: "pompnet.sid",
 resave: false,
 saveUninitialized: false,
 store: new SQLiteStore({ db: "sessions.sqlite", dir: DATA_DIR }),
 cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 1000 * 60 * 60 * 24 * 7 }
}));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false });
const clean = value => String(value || "").trim();
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.created_at });
function requireAuth(req, res, next) {
 if (!req.session.userId) return res.status(401).json({ error: "برای ادامه وارد حساب شوید." });
 next();
}
function ownedProject(userId, projectId) {
 return db.prepare("SELECT * FROM projects WHERE id=? AND user_id=?").get(projectId, userId);
}
function startUserSession(req, res, user, status = 200) {
 req.session.regenerate(err => {
  if (err) return res.status(500).json({ error: "ساخت نشست امن ناموفق بود." });
  req.session.userId = user.id;
  req.session.userRole = user.role;
  res.status(status).json({ user: publicUser(user) });
 });
}

app.get("/api/health", (req, res) => {
 try {
  db.prepare("SELECT 1 AS ok").get();
  res.json({ ok: true, app: "POMP NET CLOUD", database: "connected" });
 } catch {
  res.status(503).json({ ok: false, app: "POMP NET CLOUD", database: "disconnected" });
 }
});
app.get("/api/capabilities", (req, res) => res.json({
 product: "POMP NET CLOUD",
 userAccess: "free_forever",
 billing: false,
 payments: false,
 available: ["accounts", "local_project_records", "railway_projects", "github_services", "deployment_requests"],
 providerBacked: {
  projects: Boolean(railway.configured), services: Boolean(railway.configured), deployments: Boolean(railway.configured),
  managedDatabases: false, customDomains: false, secrets: false, buildLogs: false, metrics: false, volumes: false
 },
 note: "پروژه، سرویس GitHub و درخواست Deploy از API سرور استفاده می‌کنند؛ سایر امکانات تا پیاده‌سازی و آزمایش فعال نیستند."
}));
app.get("/api/me", (req, res) => {
 if (!req.session.userId) return res.json({ user: null });
 const user = db.prepare("SELECT id,name,email,role,created_at FROM users WHERE id=?").get(req.session.userId);
 res.json({ user: user ? publicUser(user) : null });
});
app.post("/api/auth/signup", authLimiter, async (req, res) => {
 const name = clean(req.body.name), email = clean(req.body.email).toLowerCase(), password = String(req.body.password || "");
 if (name.length < 2 || name.length > 60) return res.status(400).json({ error: "نام باید بین ۲ تا ۶۰ حرف باشد." });
 if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "ایمیل معتبر وارد کنید." });
 if (password.length < 10 || password.length > 200) return res.status(400).json({ error: "رمز عبور باید حداقل ۱۰ کاراکتر باشد." });
 const hash = await bcrypt.hash(password, 12);
 try {
  const createUser = db.transaction(() => {
   const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
   if (count === 0) {
    const expected = process.env.OWNER_BOOTSTRAP_KEY || (process.env.NODE_ENV !== "production" ? "local-owner-setup-key" : "");
    const provided = String(req.body.ownerKey || "");
    const providedBytes = Buffer.from(provided), expectedBytes = Buffer.from(expected);
    const valid = expected && providedBytes.length === expectedBytes.length && crypto.timingSafeEqual(providedBytes, expectedBytes);
    if (!valid) throw Object.assign(new Error("برای ساخت اولین حساب مدیر، کد راه‌اندازی معتبر لازم است."), { code: "OWNER_BOOTSTRAP_REQUIRED" });
   }
   const info = db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)").run(name,email,hash,count === 0 ? "owner" : "member");
   return db.prepare("SELECT * FROM users WHERE id=?").get(Number(info.lastInsertRowid));
  });
  const user = createUser.immediate();
  startUserSession(req, res, user, 201);
 } catch (err) {
  if (err.code === "OWNER_BOOTSTRAP_REQUIRED") return res.status(403).json({ error: err.message });
  if (String(err.code || "").includes("SQLITE_CONSTRAINT")) return res.status(409).json({ error: "این ایمیل قبلاً ثبت شده است." });
  throw err;
 }
});
app.post("/api/auth/login", authLimiter, async (req, res) => {
 const email = clean(req.body.email).toLowerCase(), password = String(req.body.password || "");
 const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
 if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: "ایمیل یا رمز عبور اشتباه است." });
 startUserSession(req, res, user);
});
app.post("/api/auth/logout", (req, res) => req.session.destroy(err => {
 if (err) return res.status(500).json({ error: "خروج ناموفق بود." });
 res.clearCookie("pompnet.sid", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
 res.json({ ok: true });
}));

app.get("/api/projects", requireAuth, (req,res) => {
 const projects = db.prepare("SELECT * FROM projects WHERE user_id=? ORDER BY id DESC").all(req.session.userId);
 res.json({ projects: projects.map(p => ({...p, services: db.prepare("SELECT * FROM services WHERE project_id=? ORDER BY id DESC").all(p.id)})) });
});
app.post("/api/projects", requireAuth, (req,res) => {
 const name = clean(req.body.name), description = clean(req.body.description);
 if (name.length < 2 || name.length > 80) return res.status(400).json({ error: "نام پروژه باید بین ۲ تا ۸۰ حرف باشد." });
 const result = db.prepare("INSERT INTO projects(user_id,name,description) VALUES(?,?,?)").run(req.session.userId,name,description.slice(0,500));
 res.status(201).json({ project: db.prepare("SELECT * FROM projects WHERE id=?").get(result.lastInsertRowid) });
});
app.delete("/api/projects/:id", requireAuth, async (req,res) => {
 const project = ownedProject(req.session.userId, Number(req.params.id));
 if (!project) return res.status(404).json({ error: "پروژه پیدا نشد." });
 try {
  if (project.railway_project_id) await railway.deleteProject(project.railway_project_id);
  db.prepare("DELETE FROM projects WHERE id=?").run(project.id);
  res.json({ ok: true, providerDeleted: Boolean(project.railway_project_id) });
 } catch (err) {
  res.status(err.status || 502).json({ error: err.message, code: err.code || "RAILWAY_API_ERROR" });
 }
});
app.post("/api/projects/:id/services", requireAuth, (req,res) => {
 const project = ownedProject(req.session.userId, Number(req.params.id));
 if (!project) return res.status(404).json({ error: "پروژه پیدا نشد." });
 const name = clean(req.body.name), kind = clean(req.body.kind) || "application";
 if (name.length < 2 || name.length > 80) return res.status(400).json({ error: "نام سرویس معتبر نیست." });
 if (!["application","database","worker","storage"].includes(kind)) return res.status(400).json({ error: "نوع سرویس معتبر نیست." });
 const result = db.prepare("INSERT INTO services(project_id,name,kind) VALUES(?,?,?)").run(project.id,name,kind);
 res.status(201).json({ service: db.prepare("SELECT * FROM services WHERE id=?").get(result.lastInsertRowid) });
});
app.delete("/api/services/:id", requireAuth, async (req,res) => {
 const service = db.prepare("SELECT s.*,p.user_id FROM services s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.user_id=?").get(Number(req.params.id),req.session.userId);
 if (!service) return res.status(404).json({ error: "سرویس پیدا نشد." });
 try {
  if (service.railway_service_id) await railway.deleteService(service.railway_service_id);
  db.prepare("DELETE FROM services WHERE id=?").run(service.id);
  res.json({ ok: true, providerDeleted: Boolean(service.railway_service_id) });
 } catch (err) {
  res.status(err.status || 502).json({ error: err.message, code: err.code || "RAILWAY_API_ERROR" });
 }
});
app.get("/api/integration/status", requireAuth, async (req,res) => {
 if (!railway.configured) return res.json({ configured: false, connected: false, provider: "POMP NET CLOUD", message: "اتصال امن زیرساخت هنوز توسط مدیر تنظیم نشده است." });
 try {
  const result = await railway.checkConnection();
  res.json({ configured: true, connected: result.connected, provider: "POMP NET CLOUD", account: result.account, message: "اتصال API زیرساخت برقرار است." });
 } catch (err) {
  res.status(err.status || 502).json({ configured: true, connected: false, provider: "POMP NET CLOUD", message: err.message, code: err.code });
 }
});
app.post("/api/railway/projects", requireAuth, async (req,res) => {
 if (req.session.userRole !== "owner") return res.status(403).json({ error: "ساخت منابع زیرساخت مشترک فعلاً فقط در اختیار مدیر سامانه است." });
 const name = clean(req.body.name), description = clean(req.body.description);
 if (name.length < 2 || name.length > 80) return res.status(400).json({ error: "نام پروژه باید بین ۲ تا ۸۰ حرف باشد." });
 try {
  const remote = await railway.createProject(name, description.slice(0,500));
  const result = db.prepare("INSERT INTO projects(user_id,name,description,railway_project_id,railway_environment_id) VALUES(?,?,?,?,?)").run(req.session.userId,name,description.slice(0,500),remote.id,remote.environmentId);
  res.status(201).json({ project: db.prepare("SELECT * FROM projects WHERE id=?").get(result.lastInsertRowid), provider: "connected" });
 } catch (err) {
  res.status(err.status || 502).json({ error: err.message, code: err.code || "RAILWAY_API_ERROR" });
 }
});
app.post("/api/railway/projects/:id/services", requireAuth, async (req,res) => {
 if (req.session.userRole !== "owner") return res.status(403).json({ error: "ساخت سرویس زیرساخت مشترک فعلاً فقط در اختیار مدیر سامانه است." });
 const project = ownedProject(req.session.userId, Number(req.params.id));
 if (!project || !project.railway_project_id) return res.status(404).json({ error: "پروژه ابری متصل پیدا نشد." });
 const name = clean(req.body.name), repo = clean(req.body.repo), branch = clean(req.body.branch) || "main";
 if (name.length < 2 || name.length > 80) return res.status(400).json({ error: "نام سرویس معتبر نیست." });
 if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return res.status(400).json({ error: "مخزن باید به شکل owner/repository باشد." });
 try {
  const remote = await railway.createGitHubService(project.railway_project_id,name,repo,branch);
  const result = db.prepare("INSERT INTO services(project_id,name,kind,status,railway_service_id,railway_environment_id,source_repo) VALUES(?,?,?,?,?,?,?)").run(project.id,name,"application","deploy_requested",remote.id,project.railway_environment_id,repo);
  res.status(201).json({ service: db.prepare("SELECT * FROM services WHERE id=?").get(result.lastInsertRowid), provider: "connected", message: "درخواست ساخت سرویس به API زیرساخت ارسال شد." });
 } catch (err) {
  res.status(err.status || 502).json({ error: err.message, code: err.code || "RAILWAY_API_ERROR" });
 }
});
app.post("/api/deploy/:serviceId", requireAuth, async (req,res) => {
 const service = db.prepare("SELECT s.*,p.user_id,p.railway_project_id,p.railway_environment_id AS project_environment_id FROM services s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.user_id=?").get(Number(req.params.serviceId),req.session.userId);
 if (!service) return res.status(404).json({ error: "سرویس پیدا نشد." });
 if (!service.railway_service_id) return res.status(503).json({ error: "این رکورد هنوز به سرویس واقعی زیرساخت متصل نشده است؛ Deploy انجام نشد." });
 try {
  const result = await railway.deployService(service.railway_service_id,service.railway_environment_id || service.project_environment_id);
  res.status(202).json({ ok: true, deploymentId: result.deploymentId, message: "درخواست Deploy به زیرساخت ارسال شد؛ تکمیل Build و اجرای برنامه باید از وضعیت استقرار تأیید شود." });
 } catch (err) {
  res.status(err.status || 502).json({ error: err.message, code: err.code || "RAILWAY_API_ERROR" });
 }
});

app.use(express.static(path.join(__dirname,"public")));
app.get("*", (req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT, () => console.log(`POMP NET CLOUD listening on ${PORT}`));
