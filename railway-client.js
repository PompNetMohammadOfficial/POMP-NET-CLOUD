"use strict";

const RAILWAY_API_URL = "https://backboard.railway.com/graphql/v2";

class RailwayApiError extends Error {
  constructor(message, status = 502, code = "RAILWAY_API_ERROR") {
    super(message);
    this.name = "RailwayApiError";
    this.status = status;
    this.code = code;
  }
}

class RailwayClient {
  constructor({ token = process.env.RAILWAY_API_TOKEN, endpoint = RAILWAY_API_URL, fetchImpl = globalThis.fetch } = {}) {
    this.token = token || "";
    this.endpoint = endpoint;
    this.fetchImpl = fetchImpl;
  }

  get configured() { return Boolean(this.token); }

  async request(query, variables = {}) {
    if (!this.configured) throw new RailwayApiError("اتصال زیرساخت هنوز توسط مدیر تنظیم نشده است.", 503, "PROVIDER_NOT_CONFIGURED");
    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    let payload;
    try { payload = await response.json(); }
    catch { throw new RailwayApiError("پاسخ سرویس زیرساخت قابل‌خواندن نیست."); }
    if (!response.ok || payload.errors?.length) {
      const message = payload.errors?.map(e => e.message).filter(Boolean).join("; ") || `Railway API returned HTTP ${response.status}`;
      const lower = message.toLowerCase();
      const status = /trial has expired|select a plan|billing|payment required/.test(lower) ? 402 : (response.status >= 400 && response.status < 500 ? 400 : 502);
      throw new RailwayApiError(status === 402
        ? "حساب زیرساخت اجازه ساخت منبع جدید نمی‌دهد؛ مدیر باید وضعیت طرح و اعتبار حساب را در سرویس‌دهنده فعال کند."
        : "عملیات زیرساخت انجام نشد. تنظیمات یا دسترسی API را بررسی کنید.", status, status === 402 ? "PROVIDER_PLAN_REQUIRED" : "RAILWAY_API_ERROR");
    }
    if (!payload.data) throw new RailwayApiError("پاسخ زیرساخت فاقد داده معتبر است.");
    return payload.data;
  }

  async checkConnection() {
    const data = await this.request("query PompNetConnection { me { id name email } }");
    return { connected: Boolean(data.me?.id), account: data.me ? { id: data.me.id, name: data.me.name || null } : null };
  }

  async createProject(name, description = "") {
    const data = await this.request(
      "mutation PompNetProjectCreate($input: ProjectCreateInput!) { projectCreate(input: $input) { id name } }",
      { input: { name, ...(description ? { description } : {}) } }
    );
    if (!data.projectCreate?.id) throw new RailwayApiError("سرویس‌دهنده شناسه پروژه برنگرداند.");
    const project = data.projectCreate;
    const envData = await this.request("query PompNetProjectEnvironments($id: String!) { project(id: $id) { environments { edges { node { id name } } } } }", { id: project.id });
    const environments = envData.project?.environments?.edges?.map(edge => edge.node) || [];
    return { ...project, environmentId: environments.find(env => env.name === "production")?.id || environments[0]?.id || null };
  }

  async deleteProject(projectId) {
    await this.request(
      "mutation PompNetProjectDelete($id: String!) { projectDelete(id: $id) }",
      { id: projectId }
    );
    return { deleted: true };
  }

  async deleteService(serviceId) {
    await this.request(
      "mutation PompNetServiceDelete($id: String!) { serviceDelete(id: $id) }",
      { id: serviceId }
    );
    return { deleted: true };
  }

  async deployService(serviceId, environmentId) {
    if (!environmentId) throw new RailwayApiError("محیط اجرایی پروژه پیدا نشد؛ ساخت Deploy ممکن نیست.", 409, "ENVIRONMENT_NOT_FOUND");
    const data = await this.request(
      "mutation PompNetDeploy($serviceId: String!, $environmentId: String!) { serviceInstanceDeployV2(serviceId: $serviceId, environmentId: $environmentId) }",
      { serviceId, environmentId }
    );
    const deploymentId = data.serviceInstanceDeployV2;
    if (!deploymentId) throw new RailwayApiError("سرویس‌دهنده شناسه Deploy برنگرداند.");
    return { deploymentId };
  }

  async createGitHubService(projectId, name, repo, branch = "main") {
    const data = await this.request(
      "mutation PompNetServiceCreate($input: ServiceCreateInput!) { serviceCreate(input: $input) { id name } }",
      { input: { projectId, name, source: { repo }, branch } }
    );
    if (!data.serviceCreate?.id) throw new RailwayApiError("سرویس‌دهنده شناسه سرویس برنگرداند.");
    return data.serviceCreate;
  }
}

module.exports = { RailwayClient, RailwayApiError, RAILWAY_API_URL };
