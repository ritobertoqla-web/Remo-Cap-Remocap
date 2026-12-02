import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignDistinctShotSegments,
  buildFootballEditFilterComplex,
  buildUpscaleFilterGraph,
  buildVisualShotsFromCutTimes,
  clampAiSharpenPercent,
  computeRealtimeSharpenKernel,
  resolveAspectDimensions,
  resolveTargetDimensions,
  sanitizeAiEditPlan,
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

test('resolveAspectDimensions returns exact even frame sizes for reels, cinema, square, and original', () => {
  assert.deepEqual(resolveAspectDimensions(1080, 1920, '9:16'), {
    width: 1080,
    height: 1920,
  });
  assert.deepEqual(resolveAspectDimensions(1920, 1080, '16:9'), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(resolveAspectDimensions(1920, 1080, '1:1'), {
    width: 1080,
    height: 1080,
  });
  assert.deepEqual(resolveAspectDimensions(3840, 2160, 'original'), {
    width: 3840,
    height: 2160,
  });
});

test('sanitizeAiEditPlan supports reverse, boomerang, warp_chroma, deep_glow_hit, and builds 60fps crisp filtergraph without tblend ghosting', () => {
  const sanitized = sanitizeAiEditPlan(
    {
      videoSummary: 'Player dribbles past defender and strikes top corner',
      songVibe: 'Heavy bass drop phonk',
      bpmEstimate: 140,
      detectedMoments: [
        {
          startSec: -2,
          endSec: 25,
          momentType: 'goal',
          description: 'Top corner finish',
          importanceScore: 15,
          suggestedAction: 'Slow motion drop',
        },
      ],
      beatMarkers: [
        { timeSec: 2.1, intensity: 'drop', label: 'Main drop' },
      ],
      editSegments: [
        {
          index: 1,
          sourceStartSec: 0,
          sourceEndSec: 2.2,
          speedMultiplier: 1.8,
          reverseDirection: 'forward',
          effect: 'zoom_whip_in',
          transition: 'hblur',
          beatTimeSec: 0,
          aiReason: 'Fast buildup sprint',
        },
        {
          index: 2,
          sourceStartSec: 2.5,
          sourceEndSec: 3.6,
          speedMultiplier: 1.0,
          reverseDirection: 'reverse',
          effect: 'deep_glow_hit',
          transition: 'fadewhite',
          beatTimeSec: 1.0,
          aiReason: 'Reverse rebound anticipation',
        },
        {
          index: 3,
          sourceStartSec: 4.0,
          sourceEndSec: 6.5,
          speedMultiplier: 0.55,
          reverseDirection: 'forward',
          effect: 'warp_chroma',
          transition: 'squeezeh',
          beatTimeSec: 2.1,
          aiReason: 'Warp Chroma slow-mo goal drop',
        },
        {
          index: 4,
          sourceStartSec: 7.0,
          sourceEndSec: 7.9,
          speedMultiplier: 1.2,
          reverseDirection: 'boomerang',
          effect: 'shake_warp',
          transition: 'diagtl',
          beatTimeSec: 6.4,
          aiReason: 'Boomerang celebration rebound',
        },
      ],
    },
    9.5,
    18.0,
  );

  assert.equal(sanitized.detectedMoments[0].startSec, 0);
  assert.equal(sanitized.detectedMoments[0].endSec, 9.5);
  assert.equal(sanitized.detectedMoments[0].importanceScore, 10);
  assert.equal(sanitized.editSegments.length, 4);
  assert.equal(sanitized.editSegments[1].reverseDirection, 'reverse');
  assert.equal(sanitized.editSegments[3].reverseDirection, 'boomerang');

  const complex = buildFootballEditFilterComplex({
    segments: sanitized.editSegments,
    outWidth: 1080,
    outHeight: 1920,
    outFps: 30,
    audioDurationSec: 18.0,
    denoiseStrength: 2.4,
    sharpenStrength: 0.5,
    aeSnapshot: {
      format: 'ae-property-snapshot',
      name: 'Test Snapshot',
      origin: [0.5, 0.5],
      effects: [
        {
          name: 'Scale',
          matchName: 'ADBE Scale',
          keyframes: [
            { time: 0, value: [100, 100], interpolation: 'bezier' },
            { time: 0.7, value: [130, 130], interpolation: 'linear' },
          ],
        },
        {
          name: 'Rotation',
          matchName: 'ADBE Rotate Z',
          keyframes: [
            { time: 0, value: 0, interpolation: 'linear' },
            { time: 0.7, value: 3, interpolation: 'hold' },
          ],
        },
      ],
    },
  });

  assert.match(complex.filterComplex, /fps=30/);
  assert.equal(/tblend=all_mode=average/.test(complex.filterComplex), false);
  assert.match(complex.filterComplex, /hqdn3d=/);
  assert.match(complex.filterComplex, /cas=strength=0\.50/);
  assert.match(complex.filterComplex, /reverse,setpts=/);
  assert.match(complex.filterComplex, /concat=n=2:v=1:a=0/);
  assert.match(complex.filterComplex, /rotate=/);
  assert.match(complex.filterComplex, /lenscorrection=/);
  assert.match(complex.filterComplex, /rgbashift=/);
  assert.match(complex.filterComplex, /blend=all_mode=screen/);
  assert.match(complex.filterComplex, /xfade=transition=fadewhite:duration=0\.25/);
  assert.match(complex.filterComplex, /xfade=transition=squeezeh:duration=0\.25/);
  assert.match(complex.filterComplex, /xfade=transition=diagtl:duration=0\.25/);
  assert.match(complex.filterComplex, /\[vout\]/);
  assert.match(complex.filterComplex, /\[1:a\]atrim=/);
  // Pre-enhance must occur BEFORE AE snapshot rotate & lenscorrection
  assert.ok(
    complex.filterComplex.indexOf('hqdn3d=') < complex.filterComplex.indexOf('rotate='),
    'Denoise/sharpen must execute before AE snapshot transforms',
  );
  assert.ok(complex.estimatedOutputSec > 5);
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

test('buildFootballEditFilterComplex with enableTransitions=false removes xfade and executes 3x3 Motion Tile, zoom-out, AE-signed Position, and Opacity', () => {
  const result = buildFootballEditFilterComplex({
    segments: [
      {
        index: 1,
        sourceStartSec: 0,
        sourceEndSec: 1.5,
        speedMultiplier: 1,
        reverseDirection: 'forward',
        effect: 'warp_chroma',
        transition: 'none',
        beatTimeSec: 0,
        aiReason: 'Clip 1',
      },
      {
        index: 2,
        sourceStartSec: 2,
        sourceEndSec: 3.5,
        speedMultiplier: 1,
        reverseDirection: 'reverse',
        effect: 'shake_warp',
        transition: 'none',
        beatTimeSec: 1.5,
        aiReason: 'Clip 2',
      },
    ],
    outWidth: 1080,
    outHeight: 1080,
    outFps: 60,
    audioDurationSec: 10,
    enableTransitions: false,
    aeSnapshot: {
      format: 'ae-property-snapshot',
      name: 'ZoomOut MotionTile Opacity',
      origin: [0.5, 0.5],
      effects: [
        {
          name: 'ZoomOut',
          matchName: 'ADBE Scale',
          keyframes: [
            { time: 0, value: [72, 72], interpolation: 'linear' },
            { time: 0.6, value: [100, 100], interpolation: 'bezier' },
          ],
        },
        {
          name: 'PanRight',
          matchName: 'ADBE Position',
          keyframes: [
            { time: 0, value: [80, -40], interpolation: 'linear' },
            { time: 0.6, value: [0, 0], interpolation: 'linear' },
          ],
        },
        {
          name: 'Spin',
          matchName: 'ADBE Rotate Z',
          keyframes: [
            { time: 0, value: -18, interpolation: 'linear' },
            { time: 0.6, value: 0, interpolation: 'linear' },
          ],
        },
        {
          name: 'FadeIn',
          matchName: 'ADBE Opacity',
          keyframes: [
            { time: 0, value: 40, interpolation: 'linear' },
            { time: 0.5, value: 100, interpolation: 'linear' },
          ],
        },
      ],
    },
  });

  assert.equal(/xfade=/.test(result.filterComplex), false, 'Expected ZERO xfade when enableTransitions=false');
  assert.match(result.filterComplex, /\[v0\]\[v1\]concat=n=2:v=1:a=0\[vout\]/);
  assert.match(result.filterComplex, /hstack=inputs=3/);
  assert.match(result.filterComplex, /vstack=inputs=3/);
  assert.match(result.filterComplex, /\(iw-ow\)\/2-\(/);
  assert.match(result.filterComplex, /eq=contrast='/);
  assert.equal(result.estimatedOutputSec, 3);
});

test('dual dark+bright sharpen boosts both black outlines and highlights without color distortion', () => {
  const k = computeRealtimeSharpenKernel(75);
  const nums5 = k.structureKernelMatrix.split(/\s+/).map(Number);
  assert.equal(nums5.length, 25);
  const sum5 = nums5.reduce((acc, v) => acc + v, 0);
  assert.ok(Math.abs(sum5 - 1) < 0.002, `5x5 kernel sum ${sum5} must equal 1.0`);

  const curvePts = k.darkBrightTableValues.split(/\s+/).map(Number);
  assert.equal(curvePts.length, 7);
  assert.equal(curvePts[3], 0.5);
  assert.ok(curvePts[1] < 0.16, 'Dark outlines must deepen symmetrically');
  assert.ok(curvePts[5] > 0.84, 'Bright edges must crisp up symmetrically');

  const graph = buildUpscaleFilterGraph({
    srcWidth: 576,
    srcHeight: 768,
    target: '2k_qhd',
    denoiseStrength: 2.5,
    sharpenStrength: 0.72,
  });
  assert.match(graph.filterChain, /unsharp=3:3:/);
  assert.match(graph.filterChain, /unsharp=7:7:/);
  assert.match(graph.filterChain, /lutyuv=y='clip\(val\+if\(lt\(val,90\)/);
  assert.match(graph.filterChain, /u=val:v=val/);
  assert.equal(/hue=|colorbalance=|vibrance=/.test(graph.filterChain), false);
});

test('buildVisualShotsFromCutTimes & assignDistinctShotSegments strictly separate camera shots for viral_beat_montage', () => {
  // Simulate reference cut list with a micro-flash cut (9.17 & 9.42) that should merge cleanly
  const shots = buildVisualShotsFromCutTimes([2.67, 9.17, 9.42, 10.17, 10.83, 11.67, 12.33, 13.0, 14.33], 22.47);
  assert.ok(shots.length >= 8);
  assert.equal(shots[0].source, 'scene_cut');
  assert.ok(shots.every((s, idx) => idx === 0 || s.startSec >= shots[idx - 1].endSec - 0.001));

  const segments = assignDistinctShotSegments({
    visualShots: shots,
    beatTimes: [0.5, 4.2, 5.1, 6.0, 6.9, 7.8, 8.7, 9.6],
    style: 'viral_beat_montage',
    videoDurationSec: 22.47,
    audioDurationSec: 18,
  });

  assert.ok(segments.length >= 5);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    // Segment must sit inside one real shot range and never match adjacent shot index back-to-back
    const matchedShot = shots.find(
      (s) => seg.sourceStartSec >= s.startSec - 0.001 && seg.sourceEndSec <= s.endSec + 0.001,
    );
    assert.ok(matchedShot, `Segment ${i + 1} [${seg.sourceStartSec}-${seg.sourceEndSec}] crossed a camera cut boundary`);
    if (i > 0) {
      assert.notEqual(seg.clipType, segments[i - 1].clipType, 'Adjacent cuts must use distinct shots');
    }
  }
});

test('buildFootballEditFilterComplex with pureSnapshotOnly=true strips all synthetic xfade and app FX overlays', () => {
  const result = buildFootballEditFilterComplex({
    segments: [
      {
        index: 1,
        sourceStartSec: 0,
        sourceEndSec: 1.5,
        speedMultiplier: 1,
        reverseDirection: 'forward',
        effect: 'warp_chroma',
        transition: 'fadewhite',
        beatTimeSec: 0,
        aiReason: 'Clip 1',
      },
      {
        index: 2,
        sourceStartSec: 2,
        sourceEndSec: 3.5,
        speedMultiplier: 1,
        reverseDirection: 'forward',
        effect: 'deep_glow_hit',
        transition: 'squeezeh',
        beatTimeSec: 1.5,
        aiReason: 'Clip 2',
      },
    ],
    outWidth: 1080,
    outHeight: 1920,
    outFps: 30,
    audioDurationSec: 10,
    enableTransitions: true,
    pureSnapshotOnly: true,
    denoiseStrength: 2.2,
    sharpenStrength: 0.45,
    aeSnapshot: {
      format: 'ae-property-snapshot',
      name: 'Literal Scale Only',
      origin: [0.5, 0.5],
      effects: [
        {
          name: 'Scale',
          matchName: 'ADBE Scale',
          keyframes: [
            { time: 0, value: [100, 100], interpolation: 'linear' },
            { time: 0.5, value: [120, 120], interpolation: 'linear' },
          ],
        },
      ],
    },
  });

  assert.equal(/xfade=/.test(result.filterComplex), false, 'pureSnapshotOnly must disable xfade transitions');
  assert.equal(/rgbashift=/.test(result.filterComplex), false, 'pureSnapshotOnly must omit synthetic warp_chroma rgbashift');
  assert.equal(/blend=all_mode=screen/.test(result.filterComplex), false, 'pureSnapshotOnly must omit synthetic deep_glow_hit overlay');
  assert.match(result.filterComplex, /hqdn3d=/);
  assert.match(result.filterComplex, /cas=/);
  assert.match(result.filterComplex, /\[v0\]\[v1\]concat=n=2:v=1:a=0\[vout\]/);
});
