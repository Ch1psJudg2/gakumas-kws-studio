// Builds a stand-in skeleton from a shipped secondary-motion profile, so the
// solver can be exercised without any .glb (the repository holds no art).
// Spring bones keep their authored length, rest direction and parameters;
// the humanoid bones are approximated, so use this for timing and continuity
// checks, not for judging how a particular outfit looks.
import fs from 'node:fs';
import { Bone, Object3D, Quaternion, Scene, Vector3 } from '../../public/engine/vendor/three/build/three.module.js';
import { SecondaryMotion } from '../../public/engine/gakumas-secondary-motion.js';

/** LIVE_PORTRAIT_GLB_SCALE in live-portrait.js. */
export const WORLD_SCALE = 12.5;
const PROFILE_DIR = new URL('../../public/engine/secondary-motion-profiles/', import.meta.url);

const HUMANOID = [
    ['Hips', null, [0, 0.86, 0]],
    ['Pelvis', 'Hips', [0, 0.86, 0]],
    ['Spine1', 'Hips', [0, 0.95, 0]],
    ['Spine2', 'Spine1', [0, 1.06, 0]],
    ['Neck', 'Spine2', [0, 1.27, 0]],
    ['Head', 'Neck', [0, 1.34, 0]],
    ...['Left', 'Right'].flatMap((side, index) => {
        const s = index ? -1 : 1;
        return [
            [`${side}Shoulder`, 'Spine2', [0.03 * s, 1.22, 0]],
            [`${side}Arm`, `${side}Shoulder`, [0.12 * s, 1.21, 0]],
            [`${side}ForeArm`, `${side}Arm`, [0.34 * s, 1.21, 0]],
            [`${side}Hand`, `${side}ForeArm`, [0.55 * s, 1.21, 0]],
            [`${side}UpLeg`, 'Hips', [0.08 * s, 0.82, 0]],
            [`${side}Leg`, `${side}UpLeg`, [0.08 * s, 0.45, 0]],
            [`${side}Foot`, `${side}Leg`, [0.08 * s, 0.08, 0]],
        ];
    }),
];

export function loadProfile(name) {
    const table = JSON.parse(fs.readFileSync(new URL(`${name}.json`, PROFILE_DIR), 'utf8'));
    return { ...table, skirtDriverBasis: 'gltf-unity', skirtDriverSettingsConverted: false };
}

function rootParentName(name) {
    if (/Hair|Ahoge|Braid|Ear/i.test(name)) return 'Head';
    const side = /^(Left|Right)/.exec(name)?.[1];
    if (/Leg|Thigh/i.test(name) && side) return `${side}UpLeg`;
    if (/ForeArm|Sleeve|Cuff/i.test(name) && side) return `${side}ForeArm`;
    if (/Arm/i.test(name) && side) return `${side}Arm`;
    if (/Skirt|Hip|Pelvis|Tail/i.test(name)) return 'Hips';
    return 'Spine2';
}

function driverOffset(name) {
    return /^Left/.test(name) ? 0.05 : /^Right/.test(name) ? -0.05 : 0;
}

export function buildRig(table, { worldScale = WORLD_SCALE } = {}) {
    const scene = new Scene();
    const root = new Object3D();
    root.name = 'model';
    root.scale.setScalar(worldScale);
    scene.add(root);
    const bones = new Map();
    const place = (name, parentName, world, worldRotation = null) => {
        const bone = new Bone();
        bone.name = name;
        const parent = bones.get(parentName) || root;
        parent.add(bone);
        root.updateMatrixWorld(true);
        bone.position.copy(parent.worldToLocal(new Vector3(...world).multiplyScalar(worldScale)));
        if (worldRotation) bone.quaternion.copy(parent.getWorldQuaternion(new Quaternion()).invert().multiply(worldRotation));
        bones.set(name, bone);
        return bone;
    };
    for (const [name, parent, position] of HUMANOID) place(name, parent, position);

    const records = new Map(table.springs.map(record => [record.bone, record]));
    const chainParent = name => {
        const match = /^(.*?)(\d+)(_S)$/.exec(name);
        const previous = match && `${match[1]}${Number(match[2]) - 1}${match[3]}`;
        return previous && records.has(previous) ? previous : null;
    };
    const childOf = new Map();
    for (const name of records.keys()) {
        const parent = chainParent(name);
        if (parent) childOf.set(parent, name);
    }
    for (const record of table.springs) {
        if (chainParent(record.bone) || !record.unityLocalPosition) continue;
        const parentName = rootParentName(record.bone);
        // Older profiles carry no world rest position; hang those roots just
        // off their parent bone instead.
        const world = record.modelingWorldPosition || HUMANOID.find(([name]) => name === parentName)[2]
            .map((value, axis) => value + [driverOffset(record.bone), 0.02, 0.05][axis]);
        const child = records.get(childOf.get(record.bone));
        const rotation = new Quaternion();
        if (child?.modelingWorldPosition && record.modelingWorldPosition) {
            const direction = new Vector3(...child.modelingWorldPosition).sub(new Vector3(...record.modelingWorldPosition)).normalize();
            rotation.setFromUnitVectors(new Vector3(...child.unityLocalPosition).normalize(), direction);
        } else if (child) {
            rotation.setFromUnitVectors(new Vector3(...child.unityLocalPosition).normalize(), new Vector3(0, -1, 0));
        }
        // The attachment keeps the root spring at its authored local offset, so
        // the solver measures the same unit scale as it does on a real GLB.
        const anchor = `${record.bone}_Anchor`;
        place(anchor, parentName, world.map((value, axis) => value - record.unityLocalPosition[axis]));
        place(record.bone, anchor, world, rotation);
        for (let name = childOf.get(record.bone), parent = record.bone; name; parent = name, name = childOf.get(name)) {
            const bone = new Bone();
            bone.name = name;
            bone.position.fromArray(records.get(name).unityLocalPosition);
            bones.get(parent).add(bone);
            bones.set(name, bone);
        }
    }
    scene.updateMatrixWorld(true);
    const restPose = [...bones.values()].map(bone => ({
        bone, position: bone.position.clone(), quaternion: bone.quaternion.clone(), scale: bone.scale.clone(),
    }));
    return { scene, root, bones, restPose };
}

export function bindSolver(table, rig, worldScale = WORLD_SCALE) {
    const motion = new SecondaryMotion(table);
    motion.worldScale = worldScale;
    motion.bind(rig.restPose);
    return motion;
}

const AXIS_Z = new Vector3(0, 0, 1);
const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Y = new Vector3(0, 1, 0);

/** An energetic but plausible body motion: sway, nod, twist and step. */
export function poseBody(rig, t) {
    const set = (name, axis, angle) => rig.bones.get(name).quaternion.setFromAxisAngle(axis, angle);
    rig.bones.get('Hips').position.x = 0.05 * Math.sin(t * 4);
    set('Hips', AXIS_Y, 0.2 * Math.sin(t * 3));
    set('Spine2', AXIS_Z, 0.15 * Math.sin(t * 4 + 0.5));
    set('Neck', AXIS_X, 0.12 * Math.sin(t * 5));
    set('Head', AXIS_Z, 0.35 * Math.sin(t * 5 + 1));
    set('LeftUpLeg', AXIS_X, 0.3 * Math.sin(t * 4));
    set('RightUpLeg', AXIS_X, -0.3 * Math.sin(t * 4));
}

export function springPose(motion) {
    return motion.springs.map(item => item.entry.bone.quaternion.toArray());
}

/** Per-bone angle in degrees between two springPose() samples. */
export function poseAngles(a, b) {
    return a.map((q, i) => {
        const p = b[i];
        const d = Math.min(1, Math.abs(q[0] * p[0] + q[1] * p[1] + q[2] * p[2] + q[3] * p[3]));
        return 2 * Math.acos(d) * 180 / Math.PI;
    });
}
