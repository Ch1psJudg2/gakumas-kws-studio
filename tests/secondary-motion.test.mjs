import assert from 'node:assert/strict';
import test from 'node:test';

import { SecondaryMotionHost } from '../public/engine/secondary-motion-host.js';
import { SecondaryMotionProxy } from '../public/engine/secondary-motion-proxy.js';
import { bindSolver, buildRig, loadProfile, poseAngles, poseBody, springPose, WORLD_SCALE } from './helpers/physics-rig.mjs';

// hski: slowest to come to rest. hume-schl-0000: chains plus contact history.
const PROFILES = ['hski', 'hume-schl-0000'];
const BACKGROUND = { maxFixedSteps: 3, dropRemainder: true };
const max = values => Math.max(...values);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function makeSolver(name) {
    const table = loadProfile(name);
    const rig = buildRig(table);
    return { table, rig, motion: bindSolver(table, rig) };
}

function pose(rig, time) {
    poseBody(rig, time);
    rig.root.updateMatrixWorld(true);
}

function stepsPerSecond(name, frameDelta, options) {
    const { rig, motion } = makeSolver(name);
    const before = motion.runtime.fixedSteps;
    let time = 0;
    for (let frame = 0; time < 2; frame += 1) {
        const delta = frameDelta(frame);
        time += delta;
        motion.restoreBeforeAnimation();
        pose(rig, time);
        motion.update(delta, options);
    }
    return (motion.runtime.fixedSteps - before) / time;
}

test('a listener simulates in real time at every display rate', () => {
    const rates = {
        '30 fps': () => 1 / 30,
        '60 Hz with timer jitter': frame => [0.0166, 0.0167, 0.0167][frame % 3],
        '75 Hz': () => 1 / 75,
        '144 Hz': () => 1 / 144,
    };
    for (const [label, delta] of Object.entries(rates)) {
        const rate = stepsPerSecond('hski', delta, BACKGROUND);
        assert.ok(Math.abs(rate - 60) < 1.5, `${label}: ${rate.toFixed(1)} steps/s`);
    }
});

test('a capped listener drops whole ticks it cannot run instead of queueing them', () => {
    const rate = stepsPerSecond('hski', () => 0.1, BACKGROUND);
    assert.ok(Math.abs(rate - 30) < 1.5, `${rate.toFixed(1)} steps/s`);
});

test('settle() leaves hair and cloth at rest, where a bare reset() lets them fall', () => {
    for (const name of PROFILES) {
        const drift = seed => {
            const { rig, motion } = makeSolver(name);
            pose(rig, 0.4);
            seed(motion);
            const first = springPose(motion);
            for (let frame = 0; frame < 120; frame += 1) {
                motion.restoreBeforeAnimation();
                pose(rig, 0.4);
                motion.update(1 / 60);
            }
            return poseAngles(first, springPose(motion));
        };
        const bare = drift(motion => motion.reset());
        const settled = drift(motion => motion.settle(90));
        const cut = drift(motion => motion.settle(6));
        assert.ok(mean(bare) > 5, `${name}: bare reset drifts ${mean(bare).toFixed(2)}°`);
        assert.ok(max(settled) < 0.6, `${name}: settled pose drifts up to ${max(settled).toFixed(2)}°`);
        assert.ok(mean(cut) < mean(bare) / 2, `${name}: playback cut drifts ${mean(cut).toFixed(2)}°`);
    }
});

/** A Worker stand-in whose replies arrive only when the test delivers them. */
class ManualWorker {
    constructor() {
        this.host = new SecondaryMotionHost();
        this.replies = [];
        this.inbox = [];
    }

    postMessage(message) {
        const result = this.host.handle(structuredClone(message));
        if (result) this.replies.push(result.reply);
    }

    deliver() {
        for (const data of this.replies.splice(0)) this.onmessage?.({ data });
    }

    terminate() {}
}

async function makeProxied(name) {
    const { table, rig, motion } = makeSolver(name);
    const worker = new ManualWorker();
    const proxy = new SecondaryMotionProxy({ createWorker: () => worker, onFail: reason => assert.fail(reason) });
    const bound = proxy.bind({
        restPose: rig.restPose,
        table,
        worldScale: WORLD_SCALE,
        expect: { springs: motion.springs.length, missing: motion.missing },
    });
    worker.deliver();
    assert.equal(await bound, true);
    return { rig, motion, proxy, worker };
}

test('after a seek the worker path holds the settled pose until its first answer', async () => {
    const { rig, motion, proxy, worker } = await makeProxied('hski');
    pose(rig, 0.4);
    const unsettled = springPose(motion);
    proxy.reset({ settleSteps: 60, solve: () => motion.settle(60) });
    const settled = springPose(motion);
    assert.ok(mean(poseAngles(unsettled, settled)) > 5);

    // Two frames pass before the worker replies.
    for (let frame = 0; frame < 2; frame += 1) {
        proxy.restoreBeforeAnimation();
        pose(rig, 0.4);
        proxy.update(1 / 60);
        assert.ok(max(poseAngles(settled, springPose(motion))) < 1e-3);
    }
    worker.deliver();
    proxy.restoreBeforeAnimation();
    pose(rig, 0.4);
    proxy.update(1 / 60);
    assert.ok(max(poseAngles(settled, springPose(motion))) < 0.1);
});

test('worker and in-thread solver stay identical after settling the same pose', async () => {
    for (const name of PROFILES) {
        const reference = makeSolver(name);
        const { rig, motion, proxy, worker } = await makeProxied(name);
        pose(reference.rig, 0.4);
        reference.motion.settle(60);
        pose(rig, 0.4);
        proxy.reset({ settleSteps: 60, solve: () => motion.settle(60) });
        worker.deliver();
        for (let frame = 1; frame <= 60; frame += 1) {
            const time = 0.4 + frame / 60;
            reference.motion.restoreBeforeAnimation();
            pose(reference.rig, time);
            reference.motion.update(1 / 60);

            proxy.restoreBeforeAnimation();
            pose(rig, time);
            proxy.update(1 / 60);
            worker.deliver();
        }
        // One more zero-length frame shows the newest worker answer.
        proxy.restoreBeforeAnimation();
        proxy.update(0);
        assert.deepEqual(springPose(motion), springPose(reference.motion), name);
    }
});

test('stepping the in-thread solver twice over the same frames gives the same picture', () => {
    const render = () => {
        const { rig, motion } = makeSolver('hume-schl-0000');
        pose(rig, 0);
        motion.settle(90);
        for (let frame = 1; frame <= 90; frame += 1) {
            motion.restoreBeforeAnimation();
            pose(rig, frame / 60);
            motion.update(1 / 60);
        }
        return springPose(motion);
    };
    assert.deepEqual(render(), render());
});
