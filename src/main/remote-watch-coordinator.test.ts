import { describe, expect, it } from "vitest";
import { RemoteWatchCoordinator } from "./remote-watch-coordinator.js";

describe("RemoteWatchCoordinator", () => {
  it("keeps watch alive when desktop unsubscribes while mobile watches", () => {
    const coord = new RemoteWatchCoordinator();

    expect(coord.setDesktopWatch("s1", true)).toEqual([{ type: "session.watch", sessionId: "s1", watch: true }]);
    expect(coord.subscribeRemote("phone-1", "s1")).toEqual([]);

    // Desktop closes pane -> should NOT emit watch:false while phone-1 still watches
    expect(coord.setDesktopWatch("s1", false)).toEqual([]);
    expect(coord.clientsWatching("s1")).toEqual(["phone-1"]);

    // Phone disconnects -> now watch:false is emitted
    expect(coord.releaseClient("phone-1")).toEqual([{ type: "session.watch", sessionId: "s1", watch: false }]);
    expect(coord.clientsWatching("s1")).toEqual([]);
  });

  it("suppresses hidden:true from desktop when remote client is watching", () => {
    const coord = new RemoteWatchCoordinator();

    expect(coord.setDesktopWatch("s1", true)).toEqual([{ type: "session.watch", sessionId: "s1", watch: true }]);
    expect(coord.setDesktopWatch("s1", true, true)).toEqual([{ type: "session.watch", sessionId: "s1", watch: true, hidden: true }]);

    // Remote client subscribes -> immediately clears hidden:true
    expect(coord.subscribeRemote("phone-1", "s1")).toEqual([{ type: "session.watch", sessionId: "s1", watch: true }]);

    // Desktop tries setting hidden:true again -> suppressed
    expect(coord.setDesktopWatch("s1", true, true)).toEqual([]);

    // Remote unsubscribes -> restores desktop's hidden:true
    expect(coord.unsubscribeRemote("phone-1", "s1")).toEqual([{ type: "session.watch", sessionId: "s1", watch: true, hidden: true }]);
  });

  it("refcounts multiple remote clients cleanly", () => {
    const coord = new RemoteWatchCoordinator();
    expect(coord.subscribeRemote("p1", "s2")).toEqual([{ type: "session.watch", sessionId: "s2", watch: true }]);
    expect(coord.subscribeRemote("p2", "s2")).toEqual([]);
    expect(coord.unsubscribeRemote("p1", "s2")).toEqual([]);
    expect(coord.unsubscribeRemote("p2", "s2")).toEqual([{ type: "session.watch", sessionId: "s2", watch: false }]);
  });
});
