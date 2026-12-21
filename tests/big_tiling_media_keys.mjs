// SPDX-License-Identifier: GPL-3.0-or-later
// Big Tiling: restarts of gsd-media-keys are gathered into the fewest needed.
import assert from 'node:assert/strict';

const root = new URL('../usr/share/gnome-shell/extensions/big-tiling@communitybig.org/', import.meta.url);
const {MediaKeysRestart} = await import(new URL('mediaKeys.js', root));

// A daemon that holds `key`, timers run by hand, restarts answered by hand.
// `down` is the daemon found failed; a restart answered true brings it up
// unless `refuses` is set, which is systemd's start limit.
function fakeHost(key) {
    const host = {key, timers: new Map(), pending: [], restarts: 0, probes: 0, nextId: 1,
        down: false, refuses: false};
    host.read = () => host.key;
    host.failed = done => {
        host.probes++;
        done(host.down);
    };
    host.restart = done => {
        host.restarts++;
        host.pending.push(done);
    };
    host.later = (ms, fn) => {
        host.timers.set(host.nextId, fn);
        return host.nextId++;
    };
    host.cancel = id => host.timers.delete(id);
    host.fire = () => {
        const fired = [...host.timers.values()];
        host.timers.clear();
        fired.forEach(fn => fn());
    };
    host.answer = ok => {
        host.down = !ok || host.refuses;
        host.pending.shift()(ok);
    };
    return host;
}

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

scenario('a lock that turns the extension off and on restarts nothing', () => {
    const host = fakeHost('taken');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    for (let cycle = 0; cycle < 6; cycle++) {
        host.key = 'given back';
        keys.request(null);
        keys.observe();
        host.key = 'taken';
        keys.request(() => bound++);
    }
    assert.equal(host.timers.size, 0);
    assert.equal(host.restarts, 0);
    assert.equal(host.probes, 0);
    assert.equal(bound, 0);
});

scenario('a shortcut changed in the Center probes a healthy daemon and leaves it', () => {
    const host = fakeHost('taken');
    const keys = new MediaKeysRestart(host);
    keys.observe();
    keys.recover(null);
    host.fire();
    assert.equal(host.probes, 1);
    assert.equal(host.restarts, 0);
    // Recovery is over: the next lock costs nothing again.
    keys.request(null);
    assert.equal(host.timers.size, 0);
});

scenario('turning on while the restart of turning off still runs binds once, at the end', () => {
    const host = fakeHost('taken');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'given back';
    keys.request(null);
    host.fire();
    host.key = 'taken';
    keys.request(() => bound++);
    host.answer(true);
    assert.equal(bound, 0);
    host.fire();
    assert.equal(host.restarts, 2);
    host.answer(true);
    assert.equal(bound, 1);
});

scenario('a daemon found failed comes back though the key did not change', () => {
    const host = fakeHost('taken');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.down = true;
    keys.recover(() => bound++);
    host.fire();
    assert.equal(host.restarts, 1);
    host.answer(true);
    assert.equal(host.down, false);
    assert.equal(bound, 1);
});

scenario('a target that restarts while the daemon stays failed is tried again', () => {
    const host = fakeHost('a');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'b';
    host.refuses = true;
    keys.request(() => bound++);
    host.fire();
    host.answer(true);
    assert.equal(bound, 0);
    host.refuses = false;
    host.fire();
    assert.equal(host.restarts, 2);
    host.answer(true);
    assert.equal(bound, 1);
});

scenario('turning the extension on restarts once, then binds', () => {
    const host = fakeHost('given back');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'taken';
    keys.request(() => bound++);
    host.fire();
    assert.equal(host.restarts, 1);
    assert.equal(bound, 0);
    host.answer(true);
    assert.equal(bound, 1);
    // The daemon now holds the key: asking again changes nothing.
    keys.request(() => bound++);
    host.fire();
    assert.equal(host.restarts, 1);
    assert.equal(bound, 1);
});

scenario('turning it off restarts once and binds nothing', () => {
    const host = fakeHost('taken');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    keys.request(() => bound++);
    host.key = 'given back';
    keys.request(null);
    host.fire();
    host.answer(true);
    assert.equal(host.restarts, 1);
    assert.equal(bound, 0);
});

scenario('a change during a restart runs one more, never two at once', () => {
    const host = fakeHost('a');
    const keys = new MediaKeysRestart(host);
    keys.observe();
    host.key = 'b';
    keys.request(null);
    host.fire();
    host.key = 'c';
    keys.request(null);
    host.fire();
    keys.request(null);
    host.fire();
    assert.equal(host.restarts, 1);
    host.answer(true);
    assert.equal(host.restarts, 2);
    host.answer(true);
    host.fire();
    assert.equal(host.restarts, 2);
});

scenario('a request that lands during the restart still binds after it', () => {
    const host = fakeHost('given back');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'taken';
    keys.request(() => bound++);
    host.fire();
    keys.request(() => bound++);
    host.fire();
    host.answer(true);
    assert.equal(host.restarts, 1);
    assert.equal(bound, 1);
});

scenario('a refused restart is tried again a bounded number of times', () => {
    const host = fakeHost('a');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'b';
    keys.request(() => bound++);
    host.fire();
    for (let guard = 0; guard < 20 && host.pending.length; guard++) {
        host.answer(false);
        host.fire();
    }
    assert.equal(host.restarts, 4);
    assert.equal(bound, 0);
    assert.equal(host.timers.size, 0);
});

scenario('a retry that works binds', () => {
    const host = fakeHost('a');
    const keys = new MediaKeysRestart(host);
    let bound = 0;
    keys.observe();
    host.key = 'b';
    keys.request(() => bound++);
    host.fire();
    host.answer(false);
    host.fire();
    host.answer(true);
    assert.equal(host.restarts, 2);
    assert.equal(bound, 1);
});

let failed = 0;
for (const [name, fn] of scenarios) {
    try {
        fn();
    } catch (e) {
        failed++;
        console.error(`FAIL ${name}\n  ${e.stack.split('\n').slice(0, 3).join('\n  ')}`);
    }
}
if (failed) {
    console.error(`${failed} of ${scenarios.length} Big Tiling media keys scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling media keys scenarios passed`);
