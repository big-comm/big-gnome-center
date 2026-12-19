// SPDX-License-Identifier: GPL-3.0-or-later
//
// Keeps a palette taken from the current wallpaper. The picture is read in
// the background, at 96×54, only when the wallpaper or the light/dark style
// changes; opening the launcher never waits for it.
//
// GNOME Shell already decodes this same file to draw the background, so
// reading it here adds no new kind of input. Still, only local files of a
// sane size are read, and only when the colors come from the wallpaper.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {paletteFromPixels} from './palette.js';

const BACKGROUND = 'org.gnome.desktop.background';
const INTERFACE = 'org.gnome.desktop.interface';

// Larger pictures are not read for colors (a wallpaper is a few MB).
const MAX_BYTES = 64 * 1024 * 1024;

export class WallpaperPalette {
    /** @param {Gio.Settings} settings Big Launcher's settings (color-source) */
    constructor(settings) {
        this._settings = settings;
        this.palette = null;
        this._uri = null;
        this._cancellable = null;
    }

    enable() {
        this._background = new Gio.Settings({schema_id: BACKGROUND});
        this._interface = new Gio.Settings({schema_id: INTERFACE});
        const reload = () => this._reload();
        this._background.connectObject(
            'changed::picture-uri', reload,
            'changed::picture-uri-dark', reload,
            'changed::picture-options', reload, this);
        this._interface.connectObject('changed::color-scheme', reload, this);
        this._settings.connectObject('changed::color-source', reload, this);
        this._reload();
    }

    disable() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._background?.disconnectObject(this);
        this._interface?.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._background = null;
        this._interface = null;
        this._settings = null;
        this.palette = null;
        this._uri = null;
    }

    // The picture on screen, or '' when there is none to read.
    _currentUri() {
        if (this._settings.get_string('color-source') !== 'wallpaper')
            return '';
        if (this._background.get_string('picture-options') === 'none')
            return '';
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const uri = (dark ? this._background.get_string('picture-uri-dark') : '') ||
            this._background.get_string('picture-uri');
        // Slideshows (.xml) and anything but a local file keep the accent palette.
        if (!uri.startsWith('file://') || uri.toLowerCase().endsWith('.xml'))
            return '';
        return uri;
    }

    _reload() {
        const uri = this._currentUri();
        if (uri === this._uri)
            return;
        this._uri = uri;
        this._cancellable?.cancel();
        this._cancellable = null;
        this.palette = null;
        if (!uri)
            return;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        const file = Gio.File.new_for_uri(uri);
        const fail = (e, what) => {
            if (!cancellable.is_cancelled() && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Big Launcher: cannot read the wallpaper ${what}: ${e.message}`);
        };
        file.query_info_async('standard::size,standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_LOW, cancellable, (_f, infoRes) => {
                let info;
                try {
                    info = file.query_info_finish(infoRes);
                } catch (e) {
                    fail(e, 'file');
                    return;
                }
                if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_BYTES)
                    return;
                this._decode(file, cancellable, fail);
            });
    }

    _decode(file, cancellable, fail) {
        file.read_async(GLib.PRIORITY_LOW, cancellable, (_f, res) => {
            let stream;
            try {
                stream = file.read_finish(res);
            } catch (e) {
                fail(e, 'file');
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 96, 54, false, cancellable, (_s, r) => {
                try {
                    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(r);
                    if (cancellable.is_cancelled())
                        return;
                    this.palette = paletteFromPixels(
                        pixbuf.read_pixel_bytes().toArray(), pixbuf.width, pixbuf.height,
                        pixbuf.rowstride, pixbuf.n_channels);
                } catch (e) {
                    fail(e, 'colors');
                } finally {
                    stream.close_async(GLib.PRIORITY_LOW, null, null);
                }
            });
        });
    }
}
