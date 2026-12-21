// SPDX-License-Identifier: GPL-3.0-or-later
//
// gsd-media-keys grabs its "-static" shortcuts when it starts and keeps them
// until it is restarted. GNOME Shell turns an extension off and on again each
// time one enabled before it is turned off, which a lock does once for every
// extension that does not run on the lock screen. Requests are gathered here
// and one restart runs only when the shortcut ends up different from the one
// the daemon holds, so a burst cannot reach systemd's start limit and a lock
// costs nothing. A shortcut changed in the Center also brings back a daemon
// found failed.

const SETTLE_MS = 500;
// gsd-media-keys may still be starting at login and refuse a restart.
const RETRY_MS = 1500;
const RETRIES = 3;

export class MediaKeysRestart {
    /**
     * @param {object} host
     * @param {() => string} host.read the shortcut as it is set now
     * @param {(done: (ok: boolean) => void) => void} host.restart
     * @param {(done: (failed: boolean) => void) => void} host.failed
     * @param {(ms: number, fn: () => void) => number} host.later
     * @param {(id: number) => void} host.cancel
     */
    constructor(host) {
        this._host = host;
        this._held = null;
        this._timer = 0;
        this._running = false;
        this._again = false;
        this._retries = 0;
        this._restarted = null;
        this._tookEffect = false;
        this._recovering = false;
    }

    /** Before the extension changes the shortcut: what the daemon holds. */
    observe() {
        this._held ??= this._host.read();
    }

    /** The newest request decides what runs after a restart gave the daemon the shortcut. */
    request(restarted) {
        this._restarted = restarted;
        this._retries = 0;
        if (this._running || this._recovering || this._host.read() !== this._held) {
            this._schedule(SETTLE_MS);
        } else if (this._timer) {
            this._host.cancel(this._timer);
            this._timer = 0;
        }
    }

    /** As request(), and a daemon found failed is restarted too. */
    recover(restarted) {
        this._recovering = true;
        this.request(restarted);
    }

    _schedule(ms) {
        if (this._timer)
            this._host.cancel(this._timer);
        this._timer = this._host.later(ms, () => {
            this._timer = 0;
            if (this._running)
                this._again = true;
            else
                this._run();
        });
    }

    _run() {
        this._running = true;
        const wanted = this._host.read();
        if (wanted !== this._held)
            this._restart(wanted);
        else if (this._recovering)
            this._host.failed(failed => failed ? this._restart(wanted) : this._settle(true));
        else
            this._settle(true);
    }

    _restart(wanted) {
        // The target can restart while the daemon it wants fails to start.
        this._host.restart(started => this._host.failed(failed => {
            const ok = started && !failed;
            if (ok) {
                this._held = wanted;
                this._tookEffect = true;
            }
            this._settle(ok);
        }));
    }

    _settle(ok) {
        this._running = false;
        if (this._again) {
            this._again = false;
            this._run();
        } else if (!ok) {
            if (this._timer)
                return;
            if (this._retries++ < RETRIES)
                this._schedule(RETRY_MS);
            else
                this._recovering = false;
        } else {
            this._recovering = false;
            // A request still waiting to settle may undo this restart.
            if (this._tookEffect && !this._timer) {
                this._tookEffect = false;
                this._restarted?.();
            }
        }
    }
}
