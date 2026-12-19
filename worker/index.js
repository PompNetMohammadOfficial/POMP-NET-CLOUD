import bcrypt from "bcryptjs";

const COOKIE = "pompnet.sid";
const SESSION_SECONDS = 60 * 60 * 24 * 7;
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
});
const clean = value => String(value ?? "").trim();
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.created_at });
function cookieValue(request) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === COOKIE) return decodeURIComponent(value.join("="));
  }
  return null;
}
function cookie(token, maxAge = SESSION_SECONDS) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function currentUser(request, env) {
  const token = cookieValue(request);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.id,u.name,u.email,u.role,u.created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at > datetime('now')"
  ).bind(await sha256(token)).first();
  return row || null;
}
async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function createSession(user, env) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now', ?))")
    .bind(await sha256(token), user.id, `+${SESSION_SECONDS} seconds`).run();
  return token;
}
function badOrigin(request) {
  const origin = request.headers.get("Origin");
  return origin && new URL(origin).host !== new URL(request.url).host;
}
async function handleApi(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  if (method !== "GET" && badOrigin(request)) return json({ error: "درخواست مبدأ معتبر نیست." }, 403);

  if (path === "/api/health" && method === "GET") {
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      return json({ ok: true, app: "POMP NET CLOUD", database: "connected", runtime: "cloudflare-workers" });
    } catch {
      return json({ ok: false, app: "POMP NET CLOUD", database: "disconnected" }, 503);
    }
  }
  if (path === "/api/capabilities" && method === "GET") return json({
    product: "POMP NET CLOUD", userAccess: "free_forever", billing: false, payments: false,
    available: ["accounts", "projects", "service_records"],
    providerBacked: { deployments: false, managedDatabases: false, customDomains: false, secrets: false, buildLogs: false, metrics: false, volumes: false },
    note: "اتصال به زیرساخت اجرا و ساخت منابع هنوز پیاده‌سازی نشده است."
  });

  if (path === "/api/auth/signup" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const name = clean(body.name), email = clean(body.email).toLowerCase(), password = String(body.password || "");
    if (name.length < 2 || name.length > 60) return json({ error: "نام باید بین ۲ تا ۶۰ حرف باشد." }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "ایمیل معتبر وارد کنید." }, 400);
    if (password.length < 10 || password.length > 200) return json({ error: "رمز عبور باید حداقل ۱۰ کاراکتر باشد." }, 400);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    let role = "member";
    if (count.n === 0) {
      if (!safeEqual(String(body.ownerKey || ""), String(env.OWNER_BOOTSTRAP_KEY || ""))) return json({ error: "برای ساخت اولین حساب مدیر، کد راه‌اندازی معتبر لازم است." }, 403);
      role = "owner";
    }
    const passwordHash = await bcrypt.hash(password, 12);
    try {
      const result = await env.DB.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)")
        .bind(name, email, passwordHash, role).run();
      const user = await env.DB.prepare("SELECT id,name,email,role,created_at FROM users WHERE id=?").bind(result.meta.last_row_id).first();
      const token = await createSession(user, env);
      return json({ user: publicUser(user) }, 201, { "set-cookie": cookie(token) });
    } catch (error) {
      if (/unique|constraint/i.test(String(error))) return json({ error: "این ایمیل قبلاً ثبت شده است." }, 409);
      throw error;
    }
  }

  if (path === "/api/auth/login" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = clean(body.email).toLowerCase(), password = String(body.password || "");
    const user = await env.DB.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return json({ error: "ایمیل یا رمز عبور اشتباه است." }, 401);
    const token = await createSession(user, env);
    return json({ user: publicUser(user) }, 200, { "set-cookie": cookie(token) });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const token = cookieValue(request);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
  }

  if (path === "/api/me" && method === "GET") {
    const user = await currentUser(request, env);
    return json({ user: user ? publicUser(user) : null });
  }

  const user = await currentUser(request, env);
  if (path === "/api/integration/status" && method === "GET") {
    if (!user) return json({ error: "برای ادامه وارد حساب شوید." }, 401);
    return json({ configured: false, connected: false, provider: null, message: "زیرساخت ابری هنوز متصل نشده است؛ هیچ Deploy یا منبعی ساخته نشده." });
  }
  if (path.startsWith("/api/") && !user && !(path === "/api/health" || path === "/api/capabilities")) return json({ error: "برای ادامه وارد حساب شوید." }, 401);

  if (path === "/api/projects" && method === "GET") {
    const projects = await env.DB.prepare("SELECT * FROM projects WHERE user_id=? ORDER BY id DESC").bind(user.id).all();
    for (const p of projects.results) {
      const services = await env.DB.prepare("SELECT * FROM services WHERE project_id=? ORDER BY id DESC").bind(p.id).all();
      p.services = services.results;
    }
    return json({ projects: projects.results });
  }
  if (path === "/api/projects" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const name = clean(body.name), description = clean(body.description);
    if (name.length < 2 || name.length > 80) return json({ error: "نام پروژه باید بین ۲ تا ۸۰ حرف باشد." }, 400);
    const result = await env.DB.prepare("INSERT INTO projects(user_id,name,description) VALUES(?,?,?)").bind(user.id, name, description.slice(0, 500)).run();
    const project = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(result.meta.last_row_id).first();
    return json({ project }, 201);
  }
  const projectDelete = path.match(/^\/api\/projects\/(\d+)$/);
  if (projectDelete && method === "DELETE") {
    const id = Number(projectDelete[1]);
    const owned = await env.DB.prepare("SELECT id FROM projects WHERE id=? AND user_id=?").bind(id, user.id).first();
    if (!owned) return json({ error: "پروژه پیدا نشد." }, 404);
    await env.DB.prepare("DELETE FROM projects WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  const serviceCreate = path.match(/^\/api\/projects\/(\d+)\/services$/);
  if (serviceCreate && method === "POST") {
    const projectId = Number(serviceCreate[1]);
    const owned = await env.DB.prepare("SELECT id FROM projects WHERE id=? AND user_id=?").bind(projectId, user.id).first();
    if (!owned) return json({ error: "پروژه پیدا نشد." }, 404);
    const body = await request.json().catch(() => ({}));
    const name = clean(body.name), kind = clean(body.kind) || "application";
    if (name.length < 2 || name.length > 80) return json({ error: "نام سرویس معتبر نیست." }, 400);
    if (!["application", "database", "worker", "storage"].includes(kind)) return json({ error: "نوع سرویس معتبر نیست." }, 400);
    const result = await env.DB.prepare("INSERT INTO services(project_id,name,kind) VALUES(?,?,?)").bind(projectId, name, kind).run();
    const service = await env.DB.prepare("SELECT * FROM services WHERE id=?").bind(result.meta.last_row_id).first();
    return json({ service }, 201);
  }
  const serviceDelete = path.match(/^\/api\/services\/(\d+)$/);
  if (serviceDelete && method === "DELETE") {
    const id = Number(serviceDelete[1]);
    const owned = await env.DB.prepare("SELECT s.id FROM services s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND p.user_id=?").bind(id, user.id).first();
    if (!owned) return json({ error: "سرویس پیدا نشد." }, 404);
    await env.DB.prepare("DELETE FROM services WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  const deploy = path.match(/^\/api\/deploy\/(\d+)$/);
  if (deploy && method === "POST") return json({ error: "Deploy هنوز فعال نیست؛ آداپتور زیرساخت واقعی پیاده‌سازی و آزمایش نشده است." }, 503);
  return json({ error: "مسیر پیدا نشد." }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(request, env, ctx); }
      catch (error) {
        console.error("POMP NET CLOUD API error:", error);
        return json({ error: "خطای داخلی سرویس؛ لاگ Worker را بررسی کنید." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
