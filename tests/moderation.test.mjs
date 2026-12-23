// Run: node --experimental-strip-types --no-warnings --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockedFromRows, canSeePost, visiblePosts, visibleUsers, visibleNotifications, visiblePlaces,
  withoutEmail, withoutEmails, parseReport, openReporterCount, emptyVisibility, isUuid,
} from "../src/lib/moderationRules.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const BAD = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const HIDDEN_POST = "44444444-4444-4444-8444-444444444444";
const POST = "55555555-5555-4555-8555-555555555555";

const vis = (over = {}) => ({ ...emptyVisibility(ME), ...over });

test("blocks hide both people from each other", () => {
  const rows = [
    { blocker_id: ME, blocked_id: BAD },        // I blocked BAD
    { blocker_id: OTHER, blocked_id: ME },      // OTHER blocked me
    { blocker_id: BAD, blocked_id: OTHER },     // not about me
  ];
  assert.deepEqual([...blockedFromRows(ME, rows)].sort(), [BAD, OTHER].sort());
});

test("posts by blocked users and hidden posts are filtered; owners and admins still see hidden ones", () => {
  const v = vis({ blocked: new Set([BAD]), hidden: new Set([HIDDEN_POST]) });
  assert.equal(canSeePost(v, { id: POST, user_id: BAD }), false);
  assert.equal(canSeePost(v, { id: POST, user_id: OTHER }), true);
  assert.equal(canSeePost(v, { id: HIDDEN_POST, user_id: OTHER }), false);
  assert.equal(canSeePost(v, { id: HIDDEN_POST, user_id: ME }), true);
  assert.equal(canSeePost({ ...v, isAdmin: true }, { id: HIDDEN_POST, user_id: OTHER }), true);
  // Signed-out visitors never see hidden posts
  assert.equal(canSeePost({ ...emptyVisibility(null), hidden: new Set([HIDDEN_POST]) }, { id: HIDDEN_POST, user_id: OTHER }), false);
  assert.deepEqual(visiblePosts(v, [{ id: POST, user_id: OTHER }, { id: POST, user_id: BAD }, { id: HIDDEN_POST, user_id: OTHER }]).length, 1);
  assert.deepEqual(visiblePosts(v, null), []);
});

test("user lists and notifications drop blocked people", () => {
  const v = vis({ blocked: new Set([BAD]) });
  assert.deepEqual(visibleUsers(v, [{ id: BAD }, { id: OTHER }, { user_id: BAD }]).map((u) => u.id ?? u.user_id), [OTHER]);
  assert.deepEqual(visibleNotifications(v, [{ actor_id: BAD }, { actor_id: OTHER }]).map((n) => n.actor_id), [OTHER]);
});

test("spots are dropped when their cover is missing, hidden, or by a blocked user", () => {
  const v = vis({ blocked: new Set([BAD]), hidden: new Set([HIDDEN_POST]) });
  const rows = [
    { id: "a", cover_post_id: POST, cover_image_url: "x" },
    { id: "b", cover_post_id: HIDDEN_POST, cover_image_url: "x" },
    { id: "c", cover_post_id: "p-bad", cover_image_url: "x" },
    { id: "d", cover_post_id: null, cover_image_url: null },
  ];
  const authors = new Map([[POST, OTHER], ["p-bad", BAD]]);
  assert.deepEqual(visiblePlaces(v, rows, authors).map((r) => r.id), ["a"]);
});

test("emails never leave the server", () => {
  const row = { id: OTHER, name: "Ana", email: "ana@x.com", user_email: "ana@x.com" };
  assert.deepEqual(withoutEmail(row), { id: OTHER, name: "Ana" });
  assert.equal(row.email, "ana@x.com"); // original untouched
  assert.deepEqual(withoutEmails([row]), [{ id: OTHER, name: "Ana" }]);
});

test("a report is about exactly one post or one user, with a known reason", () => {
  assert.deepEqual(parseReport({ aura_id: POST, reason: "spam" }, ME), { ok: true, auraId: POST, userId: null, reason: "spam", details: null });
  assert.equal(parseReport({ user_id: OTHER, reason: "harassment", details: "  rude  " }, ME).details, "rude");
  assert.equal(parseReport({ aura_id: POST, user_id: OTHER, reason: "spam" }, ME).ok, false);
  assert.equal(parseReport({ reason: "spam" }, ME).ok, false);
  assert.equal(parseReport({ aura_id: "nope", reason: "spam" }, ME).ok, false);
  assert.equal(parseReport({ aura_id: POST, reason: "boring" }, ME).ok, false);
  assert.equal(parseReport({ user_id: ME, reason: "spam" }, ME).ok, false);
  assert.equal(parseReport({ aura_id: POST, reason: "other", details: "x".repeat(501) }, ME).ok, false);
  assert.equal(parseReport({ aura_id: POST, reason: "other", details: 5 }, ME).ok, false);
  assert.equal(parseReport(null, ME).ok, false);
});

test("auto-hide counts different people with open reports", () => {
  assert.equal(openReporterCount([
    { reporter_id: "a", status: "open" }, { reporter_id: "a", status: "open" },
    { reporter_id: "b", status: "open" }, { reporter_id: "c", status: "dismissed" },
  ]), 2);
  assert.equal(isUuid(POST), true);
  assert.equal(isUuid("x"), false);
});
