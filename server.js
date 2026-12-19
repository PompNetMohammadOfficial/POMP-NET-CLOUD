require("dotenv").config();
const path = require("path");
const fs = require("fs");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");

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

app.get("/api/health", (req, res) => res.json({ ok: true, app: "POMP NET CLOUD", database: db.open ? "connected" : "disconnected" }));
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
 if (db.prepare("SELECT id FROM users WHERE email=?").get(email)) return res.status(409).json({ error: "این ایمیل قبلاً ثبت شده است." });
 const hash = await bcrypt.hash(password, 12);
 const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
 const info = db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)").run(name,email,hash,count === 0 ? "owner" : "member");
 req.session.userId = Number(info.lastInsertRowid);
 res.status(201).json({ user: publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(req.session.userId)) });
});
app.post("/api/auth/login", authLimiter, async (req, res) => {
 const email = clean(req.body.email).toLowerCase(), password = String(req.body.password || "");
 const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
 if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: "ایمیل یا رمز عبور اشتباه است." });
 req.session.regenerate(err => {
  if (err) return res.status(500).json({ error: "ساخت نشست امن ناموفق بود." });
  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
 });
});
app.post("/api/auth/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));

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
app.delete("/api/projects/:id", requireAuth, (req,res) => {
 const project = ownedProject(req.session.userId, Number(req.params.id));
 if (!project) return res.status(404).json({ error: "پروژه پیدا نشد." });
 db.prepare("DELETE FROM projects WHERE id=?").run(project.id);
 res.json({ ok: true });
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
app.delete("/api/services/:id", requireAuth, (req,res) => {
 const service = db.prepare("SELECT s.* FROM services s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.user_id=?").get(Number(req.params.id),req.session.userId);
 if (!service) return res.status(404).json({ error: "سرویس پیدا نشد." });
 db.prepare("DELETE FROM services WHERE id=?").run(service.id);
 res.json({ ok: true });
});

// A real provider adapter is intentionally disabled until its API endpoint and credentials are configured.
app.get("/api/integration/status", requireAuth, (req,res) => {
 const configured = Boolean(process.env.CLOUD_API_URL && process.env.CLOUD_API_TOKEN);
 res.json({ configured, provider: process.env.CLOUD_PROVIDER_LABEL || "Cloud provider", message: configured ? "اتصال تنظیم شده؛ سازگاری API باید بررسی شود." : "برای فعال‌سازی عملیات ابری، اتصال API و کلید محرمانه لازم است." });
});
app.post("/api/deploy/:serviceId", requireAuth, (req,res) => {
 if (!process.env.CLOUD_API_URL || !process.env.CLOUD_API_TOKEN) return res.status(503).json({ error: "اتصال زیرساخت ابری هنوز پیکربندی نشده است؛ هیچ Deployای انجام نشد." });
 res.status(501).json({ error: "آداپتور اختصاصی این ارائه‌دهنده هنوز پیاده‌سازی نشده است؛ عملیات اجرا نشد." });
});

app.use(express.static(path.join(__dirname,"public")));
app.get("*", (req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT, () => console.log(`POMP NET CLOUD listening on ${PORT}`));
