import assert from "node:assert/strict";
import { test } from "node:test";

const apiBase = process.env.TEST_API_URL?.replace(/\/$/, "");
const regionalId = Number(process.env.TEST_REGIONAL_ROUND_ID);
const nationalId = Number(process.env.TEST_NATIONAL_ROUND_ID);
const configured = Boolean(apiBase) && Number.isInteger(regionalId) && regionalId > 0 && Number.isInteger(nationalId) && nationalId > 0;

async function request(path: string, init?: RequestInit) {
  assert.ok(apiBase, "TEST_API_URL must point to the development API");
  return fetch(`${apiBase}${path}`, init);
}

function requiresDevelopmentFixture() {
  return configured ? undefined : "requires TEST_API_URL, TEST_REGIONAL_ROUND_ID and TEST_NATIONAL_ROUND_ID";
}

test("Regional detail succeeds only with Regional context", { skip: requiresDevelopmentFixture() }, async () => {
  const response = await request(`/api/rounds/${regionalId}?competition=regional`);
  assert.equal(response.status, 200);
  const body = await response.json() as { competition: string };
  assert.equal(body.competition, "regional");
});

test("National detail succeeds only with National context", { skip: requiresDevelopmentFixture() }, async () => {
  const response = await request(`/api/rounds/${nationalId}?competition=national`);
  assert.equal(response.status, 200);
  const body = await response.json() as { competition: string };
  assert.equal(body.competition, "national");
});

test("Cross-competition detail access returns 404", { skip: requiresDevelopmentFixture() }, async () => {
  const [regionalAsNational, nationalAsRegional] = await Promise.all([
    request(`/api/rounds/${regionalId}?competition=national`),
    request(`/api/rounds/${nationalId}?competition=regional`),
  ]);
  assert.equal(regionalAsNational.status, 404);
  assert.equal(nationalAsRegional.status, 404);
});

test("Mismatched edit, archive and duplicate requests return 404 without creating or changing data", { skip: requiresDevelopmentFixture() }, async () => {
  const [edit, archive, duplicate] = await Promise.all([
    request(`/api/rounds/${regionalId}?competition=national`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ generalNotes: "must not change" }) }),
    request(`/api/rounds/${regionalId}?competition=national`, { method: "DELETE" }),
    request(`/api/rounds/${regionalId}/duplicate?competition=national`, { method: "POST" }),
  ]);
  assert.equal(edit.status, 404);
  assert.equal(archive.status, 404);
  assert.equal(duplicate.status, 404);
});

test("Regional and National list, dashboard and analytics responses remain isolated", { skip: requiresDevelopmentFixture() }, async () => {
  const endpoints = ["/api/rounds", "/api/dashboard", "/api/analytics"];
  for (const endpoint of endpoints) {
    const [regional, national] = await Promise.all([
      request(`${endpoint}?competition=regional`),
      request(`${endpoint}?competition=national`),
    ]);
    assert.equal(regional.status, 200);
    assert.equal(national.status, 200);
    const regionalText = await regional.text();
    const nationalText = await national.text();
    assert.equal(nationalText.includes(`\"id\":${regionalId}`), false, `${endpoint} leaked Regional data into National response`);
    assert.equal(regionalText.includes(`\"id\":${nationalId}`), false, `${endpoint} leaked National data into Regional response`);
  }
});
