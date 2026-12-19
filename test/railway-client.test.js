"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RailwayClient, RailwayApiError, RAILWAY_API_URL } = require("../railway-client");

function fakeFetch(responses, seen = []) {
  return async (url, options) => {
    seen.push({ url, options, body: JSON.parse(options.body) });
    const next = responses.shift();
    return { ok: next.ok !== false, status: next.status || 200, json: async () => next.payload };
  };
}

test("refuses provider calls when no server-side token is configured", async () => {
  const client = new RailwayClient({ token: "", fetchImpl: async () => { throw new Error("should not fetch"); } });
  await assert.rejects(client.checkConnection(), error =>
    error instanceof RailwayApiError && error.code === "PROVIDER_NOT_CONFIGURED" && error.status === 503
  );
});

test("checks Railway identity using the official GraphQL endpoint without exposing credentials in output", async () => {
  const seen = [];
  const client = new RailwayClient({
    token: "test-secret",
    fetchImpl: fakeFetch([{ payload: { data: { me: { id: "acct-1", name: "Owner", email: "private@example.test" } } } }], seen)
  });
  const result = await client.checkConnection();
  assert.equal(seen[0].url, RAILWAY_API_URL);
  assert.equal(seen[0].options.headers.Authorization, "Bearer test-secret");
  assert.deepEqual(result, { connected: true, account: { id: "acct-1", name: "Owner" } });
  assert.equal(JSON.stringify(result).includes("test-secret"), false);
});

test("creates a provider project and resolves its production environment", async () => {
  const seen = [];
  const client = new RailwayClient({
    token: "test-secret",
    fetchImpl: fakeFetch([
      { payload: { data: { projectCreate: { id: "project-1", name: "POMP NET" } } } },
      { payload: { data: { project: { environments: { edges: [{ node: { id: "env-1", name: "production" } }] } } } } }
    ], seen)
  });
  const result = await client.createProject("POMP NET");
  assert.deepEqual(result, { id: "project-1", name: "POMP NET", environmentId: "env-1" });
  assert.equal(seen.length, 2);
});

test("maps expired provider trial errors to a clear plan-required response", async () => {
  const client = new RailwayClient({
    token: "test-secret",
    fetchImpl: fakeFetch([{ ok: false, status: 200, payload: { errors: [{ message: "Your trial has expired. Please select a plan to continue using Railway." }] } }])
  });
  await assert.rejects(client.createProject("POMP NET"), error =>
    error instanceof RailwayApiError && error.status === 402 && error.code === "PROVIDER_PLAN_REQUIRED"
  );
});
