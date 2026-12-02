import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpscaleFilterGraph,
  clampAiSharpenPercent,
  computeRealtimeSharpenKernel,
  resolveTargetDimensions,
} from './aiStudioRules';

test('resolveTargetDimensions scales cleanly while keeping even dimensions and portrait/landscape ratio', () => {
  assert.deepEqual(resolveTargetDimensions(1280, 720, '2k_qhd'), {
    width: 2560,
    height: 1440,
  });
  assert.deepEqual(resolveTargetDimensions(1080, 1920, '4k_uhd'), {
    width: 2160,
    height: 3840,
  });
  assert.deepEqual(resolveTargetDimensions(1920, 1080, 'native_master'), {
    width: 1920,
    height: 1080,
  });
});

test('buildUpscaleFilterGraph builds quality restoration pipeline without color saturation distortion', () => {
  const graph = buildUpscaleFilterGraph({
    srcWidth: 1280,
    srcHeight: 720,
    target: '4k_uhd',
    denoiseStrength: 3.5,
    sharpenStrength: 0.6,
  });
  assert.equal(graph.outWidth, 3840);
  assert.equal(graph.outHeight, 2160);
  assert.match(graph.filterChain, /hqdn3d=/);
  assert.match(graph.filterChain, /flags=lanczos/);
  assert.match(graph.filterChain, /cas=strength=0\.60/);
  assert.match(graph.filterChain, /gradfun=/);
  assert.equal(/hue=|colorbalance=|vibrance=/.test(graph.filterChain), false);

  const smooth = buildUpscaleFilterGraph({
    srcWidth: 1080,
    srcHeight: 1080,
    target: '60fps_smooth',
    denoiseStrength: 2,
    sharpenStrength: 0.45,
  });
  assert.match(smooth.filterChain, /fps=60/);
  assert.match(smooth.filterChain, /tblend=all_mode=average/);
});

test('computeRealtimeSharpenKernel preserves 1.0 luminance sum across all sharpen intensities', () => {
  assert.equal(clampAiSharpenPercent(-20), 0);
  assert.equal(clampAiSharpenPercent(150), 100);
  assert.equal(clampAiSharpenPercent('abc', 60), 60);

  for (const pct of [0, 35, 55, 80, 100]) {
    const k = computeRealtimeSharpenKernel(pct);
    const nums = k.kernelMatrix.split(/\s+/).map(Number);
    assert.equal(nums.length, 9);
    const sum = nums.reduce((acc, v) => acc + v, 0);
    assert.ok(Math.abs(sum - 1) < 0.001, `Kernel sum ${sum} must equal 1.0 at ${pct}%`);
    assert.ok(k.ffmpegCasStrength >= 0.15 && k.ffmpegCasStrength <= 0.85);
  }
});

test('dual sharpen preserves shadows without darkening or color distortion', () => {
  const k = computeRealtimeSharpenKernel(75);
  const nums5 = k.structureKernelMatrix.split(/\s+/).map(Number);
  assert.equal(nums5.length, 25);
  const sum5 = nums5.reduce((acc, v) => acc + v, 0);
  assert.ok(Math.abs(sum5 - 1) < 0.002, `5x5 kernel sum ${sum5} must equal 1.0`);

  const curvePts = k.darkBrightTableValues.split(/\s+/).map(Number);
  assert.equal(curvePts.length, 7);
  assert.equal(curvePts[3], 0.5);
  assert.ok(curvePts[1] >= 0.166, 'Shadows must NEVER be darkened');
  assert.ok(curvePts[2] >= 0.333, 'Mid-shadows must NEVER be darkened');
  assert.ok(curvePts[5] >= 0.833, 'Highlights stay natural or crisp');

  const graph = buildUpscaleFilterGraph({
    srcWidth: 576,
    srcHeight: 768,
    target: '2k_qhd',
    denoiseStrength: 2.5,
    sharpenStrength: 0.72,
  });
  assert.match(graph.filterChain, /unsharp=3:3:/);
  assert.match(graph.filterChain, /unsharp=7:7:/);
  assert.equal(/lutyuv=.*lt\(val,90\)/.test(graph.filterChain), false);
  assert.equal(/hue=|colorbalance=|vibrance=/.test(graph.filterChain), false);
});
