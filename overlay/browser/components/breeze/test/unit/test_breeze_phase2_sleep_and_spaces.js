/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  SLEEP_PACE_MINUTES,
  normalizeHost,
  parseKeepAwakeHosts,
  isHostKeptAwake,
  isTabEligibleForSleep,
  isTabExpired,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeTabSleep.sys.mjs");

const {
  DEFAULT_SPACE_ID,
  normalizeSpacesList,
  createSpaceRecord,
  updateSpaceRecord,
  deleteSpaceRecord,
  moveSpaceRecord,
  cycleSpaceId,
  ensureSpaceContainer,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeSpaces.sys.mjs");

const {
  stripTrackingParams,
  detectShortcutConflicts,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeShortcuts.sys.mjs");

add_task(function test_breeze_tab_sleep_policy() {
  Assert.equal(SLEEP_PACE_MINUTES.sooner, 10, "sooner pace is 10m");
  Assert.equal(SLEEP_PACE_MINUTES.normal, 30, "normal pace is 30m");
  Assert.equal(SLEEP_PACE_MINUTES.later, 120, "later pace is 120m");
  Assert.equal(SLEEP_PACE_MINUTES.never, 0, "never pace disables sleeping");

  Assert.equal(normalizeHost("https://www.GitHub.com/user/repo"), "github.com");
  Assert.equal(normalizeHost("http://[::1]:8080/api"), "[::1]");
  Assert.equal(normalizeHost("https://www.com"), "www.com");
  Assert.equal(normalizeHost("about:preferences"), "");

  const hosts = parseKeepAwakeHosts("meet.google.com, *.slack.com, *., www.notion.so");
  Assert.ok(hosts.includes("meet.google.com"));
  Assert.ok(hosts.includes("*.slack.com"));
  Assert.ok(!hosts.includes("*."), "Empty wildcard must be rejected");
  Assert.ok(isHostKeptAwake("https://meet.google.com/abc", hosts));
  Assert.ok(isHostKeptAwake("https://app.slack.com/client", hosts));
  Assert.ok(isHostKeptAwake("https://notion.so/page", hosts));
  Assert.ok(!isHostKeptAwake("https://sub.meet.google.com", hosts), "Bare host is exact-match only");
  Assert.ok(!isHostKeptAwake("https://example.com", hosts));

  const now = 1_700_000_000_000;
  const idle40m = now - 40 * 60_000;
  const baseTab = {
    selected: false,
    splitVisible: false,
    alreadyDiscarded: false,
    busy: false,
    audible: false,
    pictureInPicture: false,
    webrtcActive: false,
    hasBeforeUnload: false,
    lastInSpace: false,
    pinned: false,
    inGroup: false,
    url: "https://example.com/article",
    lastActiveAt: idle40m,
  };

  Assert.ok(isTabEligibleForSleep(baseTab, { pace: "normal", keepAwakeHosts: hosts }, now).eligible);
  Assert.ok(!isTabEligibleForSleep(baseTab, { pace: "later", keepAwakeHosts: hosts }, now).eligible);
  Assert.ok(!isTabEligibleForSleep(baseTab, { pace: "never", keepAwakeHosts: hosts }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, busy: true }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, audible: true }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, pictureInPicture: true }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, webrtcActive: true }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, url: "blob:https://example.com/123" }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, url: "file:///tmp/test.html" }, { pace: "sooner" }, now).eligible);
  Assert.ok(!isTabEligibleForSleep({ ...baseTab, url: "https://app.slack.com/x" }, { pace: "sooner", keepAwakeHosts: hosts }, now).eligible);

  Assert.ok(isTabExpired({ ...baseTab, lastActiveAt: now - 5 * 3_600_000 }, 4, now));
  Assert.ok(!isTabExpired({ ...baseTab, hasBeforeUnload: true, lastActiveAt: now - 5 * 3_600_000 }, 4, now));
  Assert.ok(!isTabExpired({ ...baseTab, lastInSpace: true, lastActiveAt: now - 5 * 3_600_000 }, 4, now));
  Assert.ok(!isTabExpired({ ...baseTab, pinned: true, lastActiveAt: now - 5 * 3_600_000 }, 4, now));
});

add_task(function test_breeze_spaces_crud_and_containers() {
  let list = normalizeSpacesList("");
  Assert.equal(list.length, 1);
  Assert.equal(list[0].id, DEFAULT_SPACE_ID);

  const created = createSpaceRecord(list, { name: "Work", colour: 1, icon: "briefcase" });
  list = created.list;
  Assert.equal(list.length, 2);

  const updated = updateSpaceRecord(list, created.space.id, { name: "Engineering", colour: 2 });
  list = updated.list;
  Assert.equal(updated.space.name, "Engineering");

  const moved = moveSpaceRecord(list, created.space.id, -1);
  Assert.ok(moved.moved);
  Assert.equal(moved.list[0].id, created.space.id);

  Assert.equal(cycleSpaceId(list, DEFAULT_SPACE_ID, 1), created.space.id);
  Assert.equal(cycleSpaceId(list, created.space.id, 1), DEFAULT_SPACE_ID);
  Assert.equal(cycleSpaceId(list, DEFAULT_SPACE_ID, -5), created.space.id);

  const mockCis = {
    createdCalls: 0,
    create(name, icon, color) {
      this.createdCalls++;
      return { userContextId: 42, name, icon, color };
    },
    getPublicIdentityFromId(id) {
      return id === 42 ? { userContextId: 42, name: "Breeze: Old" } : null;
    },
  };
  Assert.equal(ensureSpaceContainer(created.space, mockCis), 42);
  Assert.equal(ensureSpaceContainer({ ...created.space, sharesSignIns: true }, mockCis), 0);

  // Default space cannot be deleted
  Assert.ok(!deleteSpaceRecord(list, DEFAULT_SPACE_ID).deleted);
  Assert.ok(deleteSpaceRecord(list, created.space.id).deleted);

  // Clean link & shortcut sanity
  Assert.equal(
    stripTrackingParams("https://example.com/post?id=42&utm_source=x&fbclid=abc"),
    "https://example.com/post?id=42"
  );
  Assert.equal(detectShortcutConflicts().length, 0);
});
