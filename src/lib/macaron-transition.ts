// Slanted, rounded macaron stripes: they slide in over the outgoing picture,
// cover the cut, and slide on out over the incoming one.

const COLORS = ['#DF8E99', '#F6CFCB', '#F9EBB4', '#C5E6C4', '#BADCF6', '#D6C4EE', '#F7D8B5', '#BFE8DE', '#F1B3C4'];
const ANGLE = Math.PI / 4;
const STAGGER = 0.58;
const HOLD = 0.2;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function drawPill(ctx: CanvasRenderingContext2D, left: number, right: number, top: number, height: number) {
  const width = right - left;
  if (width <= 0.5) return;
  ctx.beginPath();
  ctx.roundRect(left, top, width, height, Math.min(height, width) / 2);
  ctx.fill();
}

export function drawMacaronTransition(ctx: CanvasRenderingContext2D, width: number, height: number, progress: number) {
  const p = clamp01(progress);
  const count = COLORS.length;
  const diagonal = Math.hypot(width, height);
  const spanY = diagonal + 24;
  const band = spanY / count;
  const cap = band * 0.6;
  const half = diagonal / 2 + cap + 36;
  const enterEnd = 0.5 - HOLD / 2;
  const exitStart = 0.5 + HOLD / 2;
  const maxDelay = STAGGER * 0.62;
  const active = 1 - maxDelay;

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-ANGLE);
  for (let i = 0; i < count; i++) {
    const delay = clamp01((i / (count - 1)) * 0.72 + (i % 2) * 0.28) * maxDelay;
    const top = -spanY / 2 + i * band - 1.1;
    const tall = band + 2.2;
    ctx.fillStyle = COLORS[i];
    if (p < enterEnd) {
      const t = clamp01((p / enterEnd - delay) / active);
      if (t > 0) drawPill(ctx, -half - cap, -half + 2 * half * (1 - (1 - t) ** 3), top, tall);
    } else if (p <= exitStart) {
      ctx.fillRect(-half, top, 2 * half, tall);
    } else {
      const t = clamp01(((p - exitStart) / (1 - exitStart) - delay) / active);
      drawPill(ctx, -half + 2 * half * t ** 3, half + cap, top, tall);
    }
  }
  ctx.restore();
}
