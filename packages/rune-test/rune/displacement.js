"use strict";
// Displacement: an image texture under a 96x60 height/velocity wave field, rasterised as a
// software fragment shader. The defaults mirror sirxemic/jquery.ripples:
// resolution 256 (grid scaled to 128 for PS), dropRadius 20 (scaled to 10), perturbance 0.03,
// update `g += (avg-r)*2; g *= 0.995`,
// offset from cross(dy, dx), and CLAMP_TO_EDGE sampling so waves reflect at the edges.
// Clicks add drops; the wave equation superposes them, so overlapping ripples interfere.

const SQRT = Math.sqrt;
const FLOOR = Math.floor;
const MIN = Math.min;
const MAX = Math.max;
const ABS = Math.abs;
const PI = Math.PI;

// 128x80 over a 160x100 output keeps the reference's 1.25 screen-px-per-cell speed at
// 60 Hz, while the PS paint is a quarter of the original 320x200 pixels.
const SIM_W = 96;
const SIM_H = 60;
const CELLS = SIM_W * SIM_H;
const TEX_W = 96;
const TEX_H = 60;
const DROP_RADIUS = 7.5; // jquery.ripples' 20 at 256, scaled to this 96 grid
const DROP_STRENGTH = 0.14; // the mouse-down "big" drop
const PERTURBANCE = 0.03;
// The solver rate follows the panel FPS mode. These are the reference numbers used to
// derive the per-rate wave and damping so the 75 px/s speed and wall-clock decay hold.
const REFERENCE_RATE = 22.5;
const REFERENCE_WAVE = 2.0;
const MAX_HOLD = 2.0;
const CHARGE_STRENGTH = 1.4;
const CHARGE_RADIUS = 0.45;
const FISH_SPEED = 26; // texture px/s
const FISH_TURN = 4.0; // rad/s
const MAX_FLAKES = 14;
const FLAKE_COLORS = [[255, 200, 80], [150, 220, 100], [255, 130, 90], [240, 180, 240]];

/**
 * @typedef {Object} Stage
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(hz: number) => void} setRate
 * @property {(mode: "ripples" | "food") => void} setInteraction
 * @property {(speed: number) => void} setFishSpeed
 * @property {(w: number, h: number) => void} setSize
 * @property {() => void} reset
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 */

/**
 * Base64 to bytes: the cached texture is a JS string so the plugin needs no filesystem.
 * @param {string} text
 * @returns {Uint8Array}
 */
function decode(text) {
    const out = new Uint8Array((text.length * 3) >> 2);
    let at = 0;
    let buffer = 0;
    let bits = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        let value;
        if (code >= 65 && code <= 90) {
            value = code - 65;
        } else if (code >= 97 && code <= 122) {
            value = code - 97 + 26;
        } else if (code >= 48 && code <= 57) {
            value = code - 48 + 52;
        } else if (code === 43) {
            value = 62;
        } else if (code === 47) {
            value = 63;
        } else {
            continue;
        }
        buffer = (buffer << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[at] = (buffer >> bits) & 255;
            at += 1;
        }
    }
    return out.subarray(0, at);
}

/**
 * A gradient fallback, so the stage still draws if the texture module is missing.
 * @returns {Uint8Array}
 */
function fallback() {
    const data = new Uint8Array(TEX_W * TEX_H * 4);
    for (let y = 0; y < TEX_H; y += 1) {
        for (let x = 0; x < TEX_W; x += 1) {
            const at = (y * TEX_W + x) * 4;
            data[at] = 80 + x;
            data[at + 1] = 50 + y * 2;
            data[at + 2] = 190 - x;
            data[at + 3] = 255;
        }
    }
    return data;
}

const RAW = require("./texture");
const TEXTURE = (() => {
    const data = decode(RAW);
    return data.length === TEX_W * TEX_H * 4 ? data : fallback();
})();

/**
 * @param {number} width
 * @param {number} height
 * @returns {Stage}
 */
function makeStage(width, height) {
    let frame = new Uint8Array(width * height * 4);
    let words = new Uint32Array(frame.buffer);
    const cells = CELLS * 2;
    let read = new Float32Array(cells);
    let write = new Float32Array(cells);
    let active = false;
    let accumulator = 0;
    // Derived from the panel's FPS mode by setRate().
    let rate = 60;
    let step = 1 / rate;
    let damping = Math.pow(0.995, 60 / rate);
    let wave = REFERENCE_WAVE * (REFERENCE_RATE / rate) * (REFERENCE_RATE / rate);
    let holding = false;
    let hold = 0;
    let lastNx = 0.5;
    let lastNy = 0.5;
    const source = new Uint8Array(TEX_W * TEX_H * 4);
    // One 32-bit read per sampled texel instead of three byte reads.
    const source32 = new Uint32Array(source.buffer);
    let fishT = 0;
    let fishX = TEX_W / 2;
    let fishY = TEX_H / 2;
    let fishAngle = 0;
    let fishSpeed = FISH_SPEED;
    let interaction = "ripples";
    let foodDown = false;
    /** @type {{ x: number, y: number, color: number[], phase: number }[]} */
    const flakes = [];

    /** @param {number} x @param {number} y @returns {number} */
    function heightAt(x, y) {
        const cx = x < 0 ? 0 : (x >= SIM_W ? SIM_W - 1 : x);
        const cy = y < 0 ? 0 : (y >= SIM_H ? SIM_H - 1 : y);
        return read[(cy * SIM_W + cx) * 2];
    }

    /**
     * A top-down koi: a segmented spine, side fins, and a tail that swings with the phase.
     * Drawn before the shader, so the water displaces it.
     * @param {Uint8Array} buf
     * @param {number} cx
     * @param {number} cy
     * @param {number} angle
     * @param {number} phase
     */
    function drawKoi(buf, cx, cy, angle, phase) {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const x0 = Math.max(0, Math.floor(cx - 15));
        const x1 = Math.min(TEX_W - 1, Math.ceil(cx + 15));
        const y0 = Math.max(0, Math.floor(cy - 15));
        const y1 = Math.min(TEX_H - 1, Math.ceil(cy + 15));
        for (let wy = y0; wy <= y1; wy += 1) {
            for (let wx = x0; wx <= x1; wx += 1) {
                const dx = wx - cx;
                const dy = wy - cy;
                const lx = dx * cos + dy * sin;
                const ly = -dx * sin + dy * cos;
                let red = 0;
                let green = 0;
                let blue = 0;
                let alpha = 0;
                if (lx < -8 && lx >= -14) {
                    const behind = -lx - 8;
                    const tailCentre = Math.sin(-phase * 9) * 1.6;
                    const across = ly - tailCentre;
                    const spread = 0.8 + behind * 0.9;
                    if (Math.abs(across) <= spread && Math.abs(across) > spread * 0.22) {
                        red = 225;
                        green = 100;
                        blue = 45;
                        alpha = 225;
                    }
                }
                if (lx >= -8 && lx <= 8) {
                    const t = (lx + 8) / 16;
                    const width = 2.7 * Math.sin(Math.PI * (0.08 + t * 0.84));
                    const centre = Math.sin(t * 4.5 - phase * 9) * (1 - t) * 1.8;
                    const across = ly - centre;
                    const abs = Math.abs(across);
                    if (abs <= width) {
                        const seg = t * 6;
                        const segIndex = Math.floor(seg);
                        let shade = 0.82 + 0.18 * Math.sin(segIndex * 1.7);
                        if (seg - segIndex < 0.1) {
                            shade *= 0.78;
                        }
                        if (abs > width - 0.7) {
                            shade *= 0.8;
                        }
                        const patch = (t > 0.5 && t < 0.72) || (t > 0.2 && t < 0.34);
                        if (patch && abs < width * 0.62) {
                            red = 248 * shade;
                            green = 242 * shade;
                            blue = 230 * shade;
                        } else {
                            red = 235 * shade;
                            green = 120 * shade;
                            blue = 50 * shade;
                        }
                        alpha = 255;
                        if (lx > 4.8 && lx < 5.8 && abs > width * 0.55 && abs < width * 0.8) {
                            red = 24;
                            green = 18;
                            blue = 16;
                        }
                    } else if (t > 0.24 && t < 0.5 && abs <= width + 3.2 * (1 - Math.abs(t - 0.37) / 0.13)) {
                        red = 240;
                        green = 150;
                        blue = 80;
                        alpha = 190;
                    }
                }
                if (alpha === 0) {
                    continue;
                }
                const at = (wy * TEX_W + wx) * 4;
                const a = alpha / 255;
                buf[at] = buf[at] + (red - buf[at]) * a;
                buf[at + 1] = buf[at + 1] + (green - buf[at + 1]) * a;
                buf[at + 2] = buf[at + 2] + (blue - buf[at + 2]) * a;
                buf[at + 3] = 255;
            }
        }
    }

    /** @param {Uint8Array} buf @param {number} time */
    function drawFlakes(buf, time) {
        for (const flake of flakes) {
            const bob = Math.sin(time * 2 + flake.phase) * 0.6;
            const x = Math.round(flake.x);
            const y = Math.round(flake.y + bob);
            for (let dy = -1; dy <= 0; dy += 1) {
                for (let dx = -1; dx <= 0; dx += 1) {
                    const wx = x + dx;
                    const wy = y + dy;
                    if (wx < 0 || wx >= TEX_W || wy < 0 || wy >= TEX_H) {
                        continue;
                    }
                    const at = (wy * TEX_W + wx) * 4;
                    const c = flake.color;
                    const a = 0.85;
                    buf[at] = buf[at] + (c[0] - buf[at]) * a;
                    buf[at + 1] = buf[at + 1] + (c[1] - buf[at + 1]) * a;
                    buf[at + 2] = buf[at + 2] + (c[2] - buf[at + 2]) * a;
                    buf[at + 3] = 255;
                }
            }
            const hx = x;
            const hy = y - 1;
            if (hx >= 0 && hx < TEX_W && hy >= 0 && hy < TEX_H) {
                const at = (hy * TEX_W + hx) * 4;
                buf[at] = buf[at] + (255 - buf[at]) * 0.7;
                buf[at + 1] = buf[at + 1] + (255 - buf[at + 1]) * 0.7;
                buf[at + 2] = buf[at + 2] + (255 - buf[at + 2]) * 0.7;
                buf[at + 3] = 255;
            }
        }
    }

    /** @param {number} nx @param {number} ny @param {number} strength @param {number} radius */
    function drop(nx, ny, strength, radius) {
        const cx = nx * SIM_W;
        const cy = ny * SIM_H;
        const r2 = radius * radius;
        const x0 = MAX(0, FLOOR(cx - radius));
        const x1 = MIN(SIM_W - 1, FLOOR(cx + radius));
        const y0 = MAX(0, FLOOR(cy - radius));
        const y1 = MIN(SIM_H - 1, FLOOR(cy + radius));
        for (let y = y0; y <= y1; y += 1) {
            const dy = y - cy;
            for (let x = x0; x <= x1; x += 1) {
                const dx = x - cx;
                const d2 = dx * dx + dy * dy;
                if (d2 > r2) {
                    continue;
                }
                const t = 1 - SQRT(d2) / radius;
                const d = 0.5 - Math.cos(t * PI) * 0.5;
                // A tap pushes the surface down: start at a trough, let the wave rebound.
                read[(y * SIM_W + x) * 2] -= d * strength;
            }
        }
        active = true;
        accumulator = 0;
    }

    /** @param {number} nx @param {number} ny @param {number} [count] */
    function dropFood(nx, ny, count = 3) {
        const cx = nx * TEX_W;
        const cy = ny * TEX_H;
        for (let i = 0; i < count; i += 1) {
            const angle = Math.random() * Math.PI * 2;
            const radius = Math.random() * 4;
            let fx = cx + Math.cos(angle) * radius;
            let fy = cy + Math.sin(angle) * radius;
            if (fx < 2) {
                fx = 2;
            } else if (fx > TEX_W - 3) {
                fx = TEX_W - 3;
            }
            if (fy < 2) {
                fy = 2;
            } else if (fy > TEX_H - 3) {
                fy = TEX_H - 3;
            }
            flakes.push({
                x: fx,
                y: fy,
                color: FLAKE_COLORS[Math.floor(Math.random() * FLAKE_COLORS.length)],
                phase: Math.random() * Math.PI * 2,
            });
            if (flakes.length > MAX_FLAKES) {
                flakes.shift();
            }
            drop(fx / TEX_W, fy / TEX_H, 0.018, 2.2);
        }
    }

    function update() {
        let peak = 0;
        const current = read;
        const next = write;
        for (let y = 0; y < SIM_H; y += 1) {
            const ym = y > 0 ? y - 1 : 0;
            const yp = y < SIM_H - 1 ? y + 1 : SIM_H - 1;
            const row = y * SIM_W;
            const rowM = ym * SIM_W;
            const rowP = yp * SIM_W;
            for (let x = 0; x < SIM_W; x += 1) {
                const xm = x > 0 ? x - 1 : 0;
                const xp = x < SIM_W - 1 ? x + 1 : SIM_W - 1;
                const at = (row + x) * 2;
                const h = current[at];
                const average = (
                    current[(row + xm) * 2] +
                    current[(row + xp) * 2] +
                    current[(rowM + x) * 2] +
                    current[(rowP + x) * 2]
                ) * 0.25;
                let velocity = current[at + 1] + (average - h) * wave;
                velocity *= damping;
                const heightNow = h + velocity;
                next[at] = heightNow;
                next[at + 1] = velocity;
                const ah = ABS(heightNow);
                const av = ABS(velocity);
                if (ah > peak) {
                    peak = ah;
                }
                if (av > peak) {
                    peak = av;
                }
            }
        }
        read = next;
        write = current;
        if (peak < 0.00001) {
            active = false;
            read.fill(0);
            write.fill(0);
        }
    }

    /** @param {number} hz */
    function setRate(hz) {
        const next = MAX(1, Math.round(hz));
        if (next === rate) {
            return;
        }
        rate = next;
        step = 1 / rate;
        damping = Math.pow(0.995, 60 / rate);
        wave = REFERENCE_WAVE * (REFERENCE_RATE / rate) * (REFERENCE_RATE / rate);
        accumulator = 0;
    }

    /** @param {"ripples" | "food"} mode */
    function setInteraction(mode) {
        interaction = mode === "food" ? "food" : "ripples";
        if (interaction === "food") {
            holding = false;
            hold = 0;
        }
        foodDown = false;
    }

    /** @param {number} speed */
    function setFishSpeed(speed) {
        fishSpeed = MIN(70, MAX(4, speed));
    }

    /** @param {number} w @param {number} h */
    function setSize(w, h) {
        width = w;
        height = h;
        frame = new Uint8Array(w * h * 4);
        words = new Uint32Array(frame.buffer);
    }

    function reset() {
        read.fill(0);
        write.fill(0);
        active = false;
        accumulator = 0;
        holding = false;
        hold = 0;
        foodDown = false;
        flakes.length = 0;
        fishT = 0;
        fishX = TEX_W / 2;
        fishY = TEX_H / 2;
        fishAngle = 0;
    }

    return {
        setRate,
        setInteraction,
        setFishSpeed,
        setSize,
        reset,

        /** @param {number} dt @returns {boolean} */
        step(dt) {
            fishT += dt;
            const wanderX = TEX_W / 2 + TEX_W * 0.31 * Math.sin(fishT * 0.55);
            const wanderY = TEX_H / 2 + TEX_H * 0.2 * Math.sin(fishT * 0.9 + 1.2);
            let targetX = wanderX;
            let targetY = wanderY;
            let targetFlake = -1;
            if (flakes.length > 0) {
                let best = Infinity;
                for (let i = 0; i < flakes.length; i += 1) {
                    const fdx = flakes[i].x - fishX;
                    const fdy = flakes[i].y - fishY;
                    const f2 = fdx * fdx + fdy * fdy;
                    if (f2 < best) {
                        best = f2;
                        targetX = flakes[i].x;
                        targetY = flakes[i].y;
                        targetFlake = i;
                    }
                }
            }
            const desired = Math.atan2(targetY - fishY, targetX - fishX);
            let turn = desired - fishAngle;
            while (turn > Math.PI) {
                turn -= Math.PI * 2;
            }
            while (turn < -Math.PI) {
                turn += Math.PI * 2;
            }
            const maxTurn = FISH_TURN * dt;
            if (turn > maxTurn) {
                turn = maxTurn;
            } else if (turn < -maxTurn) {
                turn = -maxTurn;
            }
            fishAngle += turn;
            const fishStep = fishSpeed * dt;
            fishX += Math.cos(fishAngle) * fishStep;
            fishY += Math.sin(fishAngle) * fishStep;
            if (fishX < 4) {
                fishX = 4;
            } else if (fishX > TEX_W - 4) {
                fishX = TEX_W - 4;
            }
            if (fishY < 4) {
                fishY = 4;
            } else if (fishY > TEX_H - 4) {
                fishY = TEX_H - 4;
            }
            if (targetFlake >= 0) {
                const flake = flakes[targetFlake];
                const mouthX = fishX + Math.cos(fishAngle) * 6;
                const mouthY = fishY + Math.sin(fishAngle) * 6;
                const mdx = flake.x - mouthX;
                const mdy = flake.y - mouthY;
                if (mdx * mdx + mdy * mdy < 9) {
                    flakes.splice(targetFlake, 1);
                    drop(flake.x / TEX_W, flake.y / TEX_H, 0.03, 2.5);
                }
            }
            if (holding) {
                hold = MIN(MAX_HOLD, hold + dt);
            }
            if (!active) {
                // The koi keeps swimming even when the water is calm.
                return true;
            }
            accumulator += MIN(dt, 0.1);
            let updates = 0;
            while (accumulator >= step && updates < 2) {
                update();
                accumulator -= step;
                updates += 1;
            }
            // Paint the last clearing update too, so the texture settles flat.
            return holding || updates > 0 || active;
        },

        /** @param {number} nx @param {number} ny */
        pointerDown(nx, ny) {
            lastNx = nx;
            lastNy = ny;
            if (interaction === "food") {
                foodDown = true;
                dropFood(nx, ny, 3);
                return;
            }
            holding = true;
            hold = 0;
        },

        /** @param {number} nx @param {number} ny */
        pointerMove(nx, ny) {
            if (interaction === "food") {
                if (foodDown) {
                    const fdx = (nx - lastNx) * TEX_W;
                    const fdy = (ny - lastNy) * TEX_H;
                    if (fdx * fdx + fdy * fdy > 36) {
                        dropFood(nx, ny, 1);
                    }
                }
                lastNx = nx;
                lastNy = ny;
                return;
            }
            if (holding) {
                const mdx = (nx - lastNx) * SIM_W;
                const mdy = (ny - lastNy) * SIM_H;
                if (mdx * mdx + mdy * mdy > 4) {
                    drop(nx, ny, DROP_STRENGTH * 0.1, DROP_RADIUS * 0.4);
                }
            }
            lastNx = nx;
            lastNy = ny;
        },

        pointerUp() {
            if (interaction === "food") {
                foodDown = false;
                return;
            }
            if (!holding) {
                return;
            }
            holding = false;
            const charge = MIN(MAX_HOLD, hold);
            const strength = DROP_STRENGTH * (1 + charge * CHARGE_STRENGTH);
            const radius = DROP_RADIUS * (1 + charge * CHARGE_RADIUS);
            hold = 0;
            drop(lastNx, lastNy, strength, radius);
        },

        paint() {
            const invW = 1 / width;
            const invH = 1 / height;
            const lightLength = SQRT(0.6 * 0.6 + 1);
            const lightX = -0.6 / lightLength;
            const lightY = 1 / lightLength;
            const texMaxX = TEX_W - 1;
            const texMaxY = TEX_H - 1;
            const ringX = lastNx * width;
            const ringY = lastNy * height;
            // Repaint the texture with the koi before sampling it through the water.
            source.set(TEXTURE);
            drawFlakes(source, fishT);
            drawKoi(source, fishX, fishY, fishAngle, fishT);
            let at = 0;
            for (let y = 0; y < height; y += 1) {
                const v = y * invH;
                const sy = v * SIM_H;
                let sy0 = sy | 0;
                if (sy0 < 0) {
                    sy0 = 0;
                } else if (sy0 > SIM_H - 2) {
                    sy0 = SIM_H - 2;
                }
                for (let x = 0; x < width; x += 1) {
                    const u = x * invW;
                    const sx = u * SIM_W;
                    let sx0 = sx | 0;
                    if (sx0 < 0) {
                        sx0 = 0;
                    } else if (sx0 > SIM_W - 2) {
                        sx0 = SIM_W - 2;
                    }
                    const base = (sy0 * SIM_W + sx0) * 2;
                    const h = read[base];
                    const hX = read[base + 2];
                    const hY = read[base + SIM_W * 2];

                    // First-order form of -normalize(cross(dy, dx)).xz: the sqrt and divide
                    // dominate the PS frame, and at this scale this is visually the same.
                    let ox = (hX - h) * SIM_W;
                    let oy = (hY - h) * SIM_H;
                    if (ox > 1) {
                        ox = 1;
                    } else if (ox < -1) {
                        ox = -1;
                    }
                    if (oy > 1) {
                        oy = 1;
                    } else if (oy < -1) {
                        oy = -1;
                    }

                    let su = u + ox * PERTURBANCE;
                    let sv = v + oy * PERTURBANCE;
                    if (su < 0) {
                        su = 0;
                    } else if (su > 1) {
                        su = 1;
                    }
                    if (sv < 0) {
                        sv = 0;
                    } else if (sv > 1) {
                        sv = 1;
                    }
                    let ix = (su * texMaxX) | 0;
                    if (ix > TEX_W - 1) {
                        ix = TEX_W - 1;
                    }
                    let iy = (sv * texMaxY) | 0;
                    if (iy > TEX_H - 1) {
                        iy = TEX_H - 1;
                    }
                    const texel = source32[iy * TEX_W + ix];
                    const red = texel & 255;
                    const green = (texel >>> 8) & 255;
                    const blue = (texel >>> 16) & 255;

                    let light = ox * lightX + oy * lightY;
                    if (light < 0) {
                        light = 0;
                    }
                    const specular = light * light * light * light * 255;
                    let r = red + specular;
                    let g = green + specular;
                    let b = blue + specular;
                    if (holding) {
                        const pdx = x - ringX;
                        const pdy = y - ringY;
                        const pd = SQRT(pdx * pdx + pdy * pdy);
                        const ring = 4 + hold * 7;
                        let edge = 1 - ABS(pd - ring) / 1.2;
                        if (edge < 0) {
                            edge = 0;
                        } else if (edge > 1) {
                            edge = 1;
                        }
                        if (edge > 0) {
                            const mix = edge * 0.85;
                            r = r + (255 - r) * mix;
                            g = g + (255 - g) * mix;
                            b = b + (255 - b) * mix;
                        }
                    }
                    let ri = r | 0;
                    let gi = g | 0;
                    let bi = b | 0;
                    if (ri < 0) {
                        ri = 0;
                    } else if (ri > 255) {
                        ri = 255;
                    }
                    if (gi < 0) {
                        gi = 0;
                    } else if (gi > 255) {
                        gi = 255;
                    }
                    if (bi < 0) {
                        bi = 0;
                    } else if (bi > 255) {
                        bi = 255;
                    }
                    words[at] = (ri | (gi << 8) | (bi << 16) | 0xff000000) >>> 0;
                    at += 1;
                }
            }
            return frame;
        },
    };
}

module.exports = { new: makeStage };
