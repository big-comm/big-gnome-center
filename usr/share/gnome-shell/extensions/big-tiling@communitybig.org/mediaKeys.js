// SPDX-License-Identifier: GPL-3.0-or-later
//
// gsd-media-keys grabs its "-static" shortcuts when it starts and keeps them
// until it is restarted. GNOME Shell turns an extension off and on again each
// time one enabled before it is turned off, which a lock does once for every
// extension that does not run on the lock screen. Requests are gathered here
// and one restart runs only when the shortcut ends up different from the one
// the daemon holds, so a burst cannot reach systemd's start limit.

const SETTLE_MS = 500;
// gsd-media-keys may still be starting at login and refuse a restart.
const RETRY_MS = 1500;
const RETRIES = 3;

export class MediaKeysRestart {
    /**
     * @param {object} host
     * @param {() => string} host.read the shortcut as it is set now
     * @param {(done: (ok: boolean) => void) => void} host.restart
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
    }

    /** Before the extension changes the shortcut: what the daemon holds. */
    observe() {
        this._held ??= this._host.read();
    }

    /** The newest request decides what runs once the daemon has the shortcut. */
    request(restarted) {
        this._restarted = restarted;
        this._retries = 0;
        this._schedule(SETTLE_MS);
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
        const wanted = this._host.read();
        if (wanted === this._held) {
            this._restarted?.();
            return;
        }
        this._running = true;
        this._host.restart(ok => {
            this._running = false;
            if (ok)
                this._held = wanted;
            if (this._again) {
                this._again = false;
                this._run();
            } else if (ok) {
                this._restarted?.();
            } else if (!this._timer && this._retries++ < RETRIES) {
                this._schedule(RETRY_MS);
            }
        });
    }
}
