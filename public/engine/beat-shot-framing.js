// What a shot shows of an actor, as shares of the actor's height: where the top and
// the bottom edge of the picture are. The values of medium, bust and group follow the
// generic layouts that come with the 3D scenes, so that an actor is framed the same
// way in front of a picture as in a room.
const SHOT_RANGES = Object.freeze({
    wide: { top: 1.1, bottom: 0.14, fov: 43.6 },
    medium: { top: 1.06, bottom: 0.32, fov: 43.6 },
    bust: { top: 1.06, bottom: 0.54, fov: 31.89 },
    reaction: { top: 1.06, bottom: 0.54, fov: 31.89 },
    // The face alone: little air above the hair, and the chin above the subtitle.
    close: { top: 1.01, bottom: 0.775, fov: 24.6 },
});
// A close-up of several actors has to leave room for all of them.
const GROUP_CLOSE = Object.freeze({ top: 1.06, bottom: 0.72, fov: 24.6 });
const GROUP_RETREAT = Object.freeze([0, 0, 3.5, 6.5]);
const DEFAULT_HEIGHT = 1.6;

/** Camera of a shot for an actor who stands at the origin and faces +z. */
export function actorShotView(shot, modelFrame = null, { scale = 1, count = 1 } = {}) {
    const range = shot === 'close' && count > 1 ? GROUP_CLOSE : SHOT_RANGES[shot] || SHOT_RANGES.medium;
    const measured = Number(modelFrame?.height);
    // Props and large ornaments are part of the measured box.
    const height = measured > 0 ? Math.min(1.85, Math.max(1.4, measured)) : DEFAULT_HEIGHT;
    const footY = measured > 0 ? Number(modelFrame.footY) || 0 : 0;
    const y = (footY + height * (range.top + range.bottom) / 2) * scale;
    const distance = height * (range.top - range.bottom) / (2 * Math.tan(range.fov * Math.PI / 360)) * scale;
    const z = distance + GROUP_RETREAT[Math.min(count, GROUP_RETREAT.length - 1)];
    return { position: [0, y, z], target: [0, y, 0], up: [0, 1, 0], fov: range.fov };
}

/**
 * Whether the shot is framed on the actor instead of by the scene. Pictures have no
 * camera, and some scenes only bring an overview. In all others only the close-up of
 * a single actor is framed here.
 */
export function framesActor(shot, layout, count = 1) {
    if (!layout) return true;
    if (layout.genericShot) return shot === 'close' && count === 1;
    return shot === 'close' || shot === 'bust' || layout.id === 'overview';
}
