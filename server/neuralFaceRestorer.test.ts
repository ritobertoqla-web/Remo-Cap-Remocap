import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FFHQ_256_TEMPLATE,
  GPEN_PATCH_SIZE,
  applyLumaMatchedFeatherBlend,
  buildFeatheredEllipticalMask,
  computeIoU,
  computeNms,
  decodeRetinaFaceOutputs,
  estimateSimilarityMatrix5pt,
  invertAffine2x3,
} from './neuralFaceRestorer';

test('estimateSimilarityMatrix5pt and invertAffine2x3 round-trip 5 facial landmarks cleanly', () => {
  // Simulate rotated, scaled, translated face in a 1080x1080 frame
  const angle = 0.22;
  const scale = 1.45;
  const tx = 310;
  const ty = 180;
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;

  const detectedLandmarks = FFHQ_256_TEMPLATE.map(([x, y]) => [
    cos * x - sin * y + tx,
    sin * x + cos * y + ty,
  ]) as Array<[number, number]>;

  const M = estimateSimilarityMatrix5pt(detectedLandmarks, FFHQ_256_TEMPLATE);
  const invM = invertAffine2x3(M);

  for (let i = 0; i < 5; i++) {
    const [sx, sy] = detectedLandmarks[i];
    const ux = M[0] * sx + M[1] * sy + M[2];
    const uy = M[3] * sx + M[4] * sy + M[5];
    assert.ok(Math.abs(ux - FFHQ_256_TEMPLATE[i][0]) < 0.05);
    assert.ok(Math.abs(uy - FFHQ_256_TEMPLATE[i][1]) < 0.05);

    const rx = invM[0] * ux + invM[1] * uy + invM[2];
    const ry = invM[3] * ux + invM[4] * uy + invM[5];
    assert.ok(Math.abs(rx - sx) < 0.05);
    assert.ok(Math.abs(ry - sy) < 0.05);
  }
});

test('decodeRetinaFaceOutputs and computeNms filter duplicates and decode stride boxes', () => {
  const detSize = 480;
  const detScale = 0.5; // frame is 960px wide
  const outputs: Record<string, { data: Float32Array }> = {
    '0': { data: new Float32Array(3600 * 2) },
    '1': { data: new Float32Array(900 * 2) },
    '2': { data: new Float32Array(225 * 2) },
    '3': { data: new Float32Array(3600 * 2 * 4) },
    '4': { data: new Float32Array(900 * 2 * 4) },
    '5': { data: new Float32Array(225 * 2 * 4) },
    '6': { data: new Float32Array(3600 * 2 * 10) },
    '7': { data: new Float32Array(900 * 2 * 10) },
    '8': { data: new Float32Array(225 * 2 * 10) },
  };

  // Place two overlapping faces on stride 16 (grid 30x30) at cell (10, 10)
  const stride = 16;
  const cellIdx = 10 * 30 + 10;
  for (const anchorOffset of [0, 1]) {
    const i = cellIdx * 2 + anchorOffset;
    outputs['1'].data[i] = anchorOffset === 0 ? 0.88 : 0.72;
    outputs['4'].data[i * 4 + 0] = 2.0;
    outputs['4'].data[i * 4 + 1] = 2.5;
    outputs['4'].data[i * 4 + 2] = 2.0;
    outputs['4'].data[i * 4 + 3] = 2.5;
    outputs['7'].data[i * 10 + 0] = -0.8;
    outputs['7'].data[i * 10 + 1] = -0.8;
    outputs['7'].data[i * 10 + 2] = 0.8;
    outputs['7'].data[i * 10 + 3] = -0.8;
    outputs['7'].data[i * 10 + 4] = 0.0;
    outputs['7'].data[i * 10 + 5] = 0.0;
    outputs['7'].data[i * 10 + 6] = -0.6;
    outputs['7'].data[i * 10 + 7] = 1.0;
    outputs['7'].data[i * 10 + 8] = 0.6;
    outputs['7'].data[i * 10 + 9] = 1.0;
  }

  const decoded = decodeRetinaFaceOutputs(outputs, detSize, detScale, 0.45);
  assert.equal(decoded.length, 1);
  assert.ok(Math.abs(decoded[0].score - 0.88) < 1e-4);
  const cx = (10 * stride) / detScale;
  const cy = (10 * stride) / detScale;
  assert.ok(decoded[0].box[0] < cx && decoded[0].box[2] > cx);
  assert.ok(decoded[0].box[1] < cy && decoded[0].box[3] > cy);

  assert.equal(computeIoU([0, 0, 100, 100], [0, 0, 100, 100]), 1);
  assert.equal(computeNms([], 0.4, 4).length, 0);
});

test('applyLumaMatchedFeatherBlend preserves frame brightness and creates zero dark borders', () => {
  const mask = buildFeatheredEllipticalMask(GPEN_PATCH_SIZE);
  assert.equal(mask[0], 0, 'Corner border of feather mask must be 0');
  assert.equal(mask[(GPEN_PATCH_SIZE / 2) * GPEN_PATCH_SIZE + GPEN_PATCH_SIZE / 2], 1, 'Center of mask must be 1');

  const W = 400;
  const H = 400;
  const dstRgb = new Uint8Array(W * H * 3);
  dstRgb.fill(110); // Dark-midtone neutral scene brightness

  // Simulate a darker patch (value 90) being pasted back into a brighter 110 region
  const patchRgb = new Uint8Array(GPEN_PATCH_SIZE * GPEN_PATCH_SIZE * 3);
  patchRgb.fill(90);

  // Identity translation mapping frame center [72..328] -> [0..256]
  const forwardM: [number, number, number, number, number, number] = [1, 0, -72, 0, 1, -72];
  applyLumaMatchedFeatherBlend({
    dstRgb,
    frameW: W,
    frameH: H,
    restoredPatchRgb: patchRgb,
    forwardAffine: forwardM,
    strength01: 0.85,
  });

  // Outer pixel untouched
  assert.equal(dstRgb[0], 110);
  // Center pixel should remain close to 110 (luma-matched), NOT drop down to 90!
  const centerIdx = (200 * W + 200) * 3;
  assert.ok(
    dstRgb[centerIdx] >= 104,
    `Luma-matched blend prevented darkening: got ${dstRgb[centerIdx]} vs scene 110`,
  );
});
