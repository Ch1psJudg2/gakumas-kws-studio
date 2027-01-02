// Star eyes for the characters the game has none for (see star-eye-resources.js).
// The game's own atlases are the eye texture of the character, nine times, with a
// sparkle that grows and fades over the pupil. All eye textures share one layout, so
// the same can be drawn from the textures the actor already has.

export const COMPOSED_STAR_EYES = Object.freeze({
    hkne: { tileX: 3, tileY: 3, tileFPS: 10, glow: '#ffd75e' },
    krnh: { tileX: 3, tileY: 3, tileFPS: 10, glow: '#8f7bff' },
    nasr: { tileX: 3, tileY: 3, tileFPS: 10, glow: '#ff9be6' },
});

const CELL = 512;
// Shares of one eye texture: both pupils, and the half axes of an iris.
const EYES = Object.freeze([[0.26, 0.508], [0.742, 0.508]]);
const IRIS = Object.freeze([0.2, 0.258]);
const RAY = 0.27;
// Size of the sparkle in the nine frames, as in the game.
const SIZES = Object.freeze([0.5, 0.85, 1, 0.95, 0.85, 0.74, 0.62, 0.5, 0.4]);

function drawStar(ctx, x, y, radius, glow) {
    const waist = radius * 0.05;
    ctx.beginPath();
    ctx.moveTo(x, y - radius);
    ctx.quadraticCurveTo(x + waist * 0.55, y - waist, x + radius * 0.94, y);
    ctx.quadraticCurveTo(x + waist, y + waist * 0.55, x, y + radius);
    ctx.quadraticCurveTo(x - waist * 0.55, y + waist, x - radius * 0.94, y);
    ctx.quadraticCurveTo(x - waist, y - waist * 0.55, x, y - radius);
    ctx.closePath();
    ctx.shadowColor = glow;
    ctx.fillStyle = '#ffffff';
    // A wide coloured glow, a narrow one, and the white shape itself.
    for (const blur of [0.09, 0.03, 0]) {
        ctx.shadowBlur = CELL * blur;
        ctx.fill();
    }
    const core = ctx.createRadialGradient(x, y, 0, x, y, radius * 0.3);
    core.addColorStop(0, '#ffffff');
    core.addColorStop(0.45, 'rgba(255, 255, 255, 0.9)');
    core.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(x - radius * 0.3, y - radius * 0.3, radius * 0.6, radius * 0.6);
}

function atlasOf(THREE, source, { tileX, tileY }, glow) {
    const image = source?.image;
    if (!image?.width) return null;
    const canvas = document.createElement('canvas');
    canvas.width = CELL * tileX;
    canvas.height = CELL * tileY;
    const ctx = canvas.getContext('2d');
    for (let frame = 0; frame < tileX * tileY; frame += 1) {
        const left = (frame % tileX) * CELL;
        const top = Math.floor(frame / tileX) * CELL;
        ctx.drawImage(image, left, top, CELL, CELL);
        if (!glow) continue;
        for (const [x, y] of EYES) {
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(left + x * CELL, top + 0.5 * CELL, IRIS[0] * CELL, IRIS[1] * CELL, 0, 0, Math.PI * 2);
            ctx.clip();
            drawStar(ctx, left + x * CELL, top + y * CELL, RAY * CELL * (SIZES[frame] ?? 0.5), glow);
            ctx.restore();
        }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = source.colorSpace;
    texture.flipY = source.flipY;
    texture.channel = source.channel || 0;
    texture.anisotropy = source.anisotropy;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
}

/** The same three maps that star-eye-resources.js lists for the other characters. */
export function composeStarEyes(THREE, idolId, { map, shade, def }) {
    const spec = COMPOSED_STAR_EYES[idolId];
    const texture = spec && atlasOf(THREE, map, spec, spec.glow);
    if (!texture) return null;
    // The sparkle shines by itself, so it is just as bright where the eye is in shadow.
    return { texture, shade: atlasOf(THREE, shade, spec, spec.glow), def: atlasOf(THREE, def, spec, '') };
}
