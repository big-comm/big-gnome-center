// SPDX-License-Identifier: GPL-3.0-or-later
//
// GLSL glow for the focused window: a crisp ring on the window edge and a
// soft halo outside it. The inside stays fully transparent, so the effect
// never tints the window, translucent ones included.
//
// GNOME 50 draws it with Shell.GLSLEffect; GNOME 51 removed that class, so
// there the same shader runs as a Clutter.ShaderEffect snippet.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

const UNIFORMS = ['width', 'height', 'pad', 'radius', 'border', 'glow', 'red', 'green', 'blue', 'strength'];

const DECLARATIONS = `
${UNIFORMS.map(name => `uniform float ${name};`).join('\n')}

float rounded_box(vec2 p, vec2 half_size, float r) {
    vec2 q = abs(p) - half_size + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
`;

const BODY = `
vec2 size = vec2(width, height);
vec2 p = cogl_tex_coord_in[0].xy * size - size * 0.5;
vec2 half_size = size * 0.5 - vec2(pad);
float r = min(radius, min(half_size.x, half_size.y));
float d = rounded_box(p, half_size, r);

float ring = smoothstep(-0.75, 0.25, d) * (1.0 - smoothstep(border - 0.25, border + 0.75, d));
float halo = 0.0;
if (glow > 0.0 && d > 0.0)
    halo = exp(-max(d - border, 0.0) / (glow * 0.38)) * 0.62 *
        (1.0 - smoothstep(border + glow * 0.9, border + glow, d));
float a = clamp(max(ring, halo) * strength, 0.0, 1.0);
cogl_color_out = vec4(vec3(red, green, blue) * a, a);
`;

/**
 * @param {object} p geometry and color
 * @param {number} p.width actor width
 * @param {number} p.height actor height
 * @param {number} p.pad distance from the actor edge to the window frame
 * @param {number} p.radius window corner radius
 * @param {number} p.border ring width
 * @param {number} p.glow halo size
 * @param {number[]} p.rgb color, 0..1
 * @param {number} p.strength overall opacity, 0..1
 */
function setParams({width, height, pad, radius, border, glow, rgb, strength}) {
    const values = {
        width, height, pad, radius, border, glow,
        red: rgb[0], green: rgb[1], blue: rgb[2], strength,
    };
    for (const name of UNIFORMS)
        this._setUniform(name, values[name]);
    this.queue_repaint();
}

// GNOME 50 has Shell.GLSLEffect; GNOME 51 removed it for Clutter.ShaderEffect.
function glslGlowEffect() {
    return GObject.registerClass({
        GTypeName: 'CommunityBigTilingGlowEffect',
    }, class GlowEffect extends Shell.GLSLEffect {
        constructor() {
            super();
            this._locations = {};
            for (const name of UNIFORMS)
                this._locations[name] = this.get_uniform_location(name);
        }

        vfunc_build_pipeline() {
            this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, BODY, true);
        }

        _setUniform(name, value) {
            this.set_uniform_float(this._locations[name], 1, [value]);
        }
    });
}

function shaderGlowEffect() {
    return GObject.registerClass({
        GTypeName: 'CommunityBigTilingGlowEffect',
    }, class GlowEffect extends Clutter.ShaderEffect {
        vfunc_get_static_snippet() {
            const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
            snippet.set_replace(BODY);
            return snippet;
        }

        // GJS sends a whole number as an int; the shader's uniforms are
        // floats, so a tiny fraction keeps the value a float.
        _setUniform(name, value) {
            this.set_uniform_value(name, Number.parseFloat(value) + 1e-6);
        }
    });
}

export const GlowEffect = Shell.GLSLEffect ? glslGlowEffect() : shaderGlowEffect();
GlowEffect.prototype.setParams = setParams;
