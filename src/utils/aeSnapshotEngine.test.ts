import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AE_BUILTIN_SNAPSHOT_PRESETS,
  SAMPLE_AE_SNAPSHOT_JSON,
  applySnapshotAtTime,
  interpolateKeyframes,
  parseAePropertySnapshot,
  syncClipsToAudioBeats,
} from './aeSnapshotEngine';

test('parseAePropertySnapshot parses format=ae-property-snapshot with time/keyTime, origin, and logs unsupportedReason', () => {
  const { snapshot, warnings } = parseAePropertySnapshot({
    format: 'ae-property-snapshot',
    name: 'Test Export',
    origin: [960, 540],
    compSize: { width: 1920, height: 1080 },
    effects: [
      {
        name: 'Scale Motion',
        matchName: 'ADBE Scale',
        keyframes: [
          { keyTime: 0, keyValue: [100, 100], interpolation: 'linear' },
          { keyTime: 1.0, keyValue: [140, 140], interpolation: 'bezier' },
        ],
      },
      {
        name: 'Unsupported Shader',
        matchName: 'THIRD_PARTY_RAYTRACE_3D',
        propertyName: 'Extrusion Bevel',
        keyframes: [{ time: 0, value: 12, interpolation: 'hold' }],
      },
    ],
  });

  assert.equal(snapshot.format, 'ae-property-snapshot');
  assert.deepEqual(snapshot.origin, [960, 540]);
  assert.equal(snapshot.effects.length, 2);
  assert.equal(snapshot.effects[0].keyframes[1].time, 1.0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].unsupportedReason, /THIRD_PARTY_RAYTRACE_3D/);
});

test('interpolateKeyframes handles linear, bezier, and hold accurately for scalars and vectors', () => {
  const linearVal = interpolateKeyframes(
    [
      { time: 0, value: 10, interpolation: 'linear' },
      { time: 2, value: 30, interpolation: 'linear' },
    ],
    1.0,
  );
  assert.equal(linearVal, 20);

  const holdVal = interpolateKeyframes(
    [
      { time: 0, value: [100, 200], interpolation: 'hold' },
      { time: 2, value: [300, 400], interpolation: 'linear' },
    ],
    1.95,
  );
  assert.deepEqual(holdVal, [100, 200]);

  const bezierVal = interpolateKeyframes(
    [
      { time: 0, value: 0, interpolation: 'bezier' },
      { time: 1, value: 100, interpolation: 'linear' },
    ],
    0.25,
  ) as number;
  // Smooth S-curve at 0.25 should lag below 25 (linear) and stay strictly between 0 and 25
  assert.ok(bezierVal > 0 && bezierVal < 25, `Expected smooth bezier curve < 25, got ${bezierVal}`);
  assert.equal(
    interpolateKeyframes(
      [
        { time: 0, value: 0, interpolation: 'bezier' },
        { time: 1, value: 100, interpolation: 'linear' },
      ],
      0.5,
    ),
    50,
  );
});

test('applySnapshotAtTime executes Scale, Position, Rotation, Opacity, Reverse, and unsupportedReason warnings', () => {
  const { snapshot } = parseAePropertySnapshot({
    format: 'ae-property-snapshot',
    origin: [0.5, 0.5],
    effects: [
      {
        name: 'Zoom',
        matchName: 'ADBE Scale',
        keyframes: [
          { time: 0, value: [100, 100], interpolation: 'linear' },
          { time: 1, value: [150, 150], interpolation: 'linear' },
        ],
      },
      {
        name: 'Move',
        matchName: 'ADBE Position',
        keyframes: [
          { time: 0, value: [0, 0], interpolation: 'linear' },
          { time: 1, value: [40, -20], interpolation: 'linear' },
        ],
      },
      {
        name: 'Spin',
        matchName: 'ADBE Rotate Z',
        keyframes: [
          { time: 0, value: 0, interpolation: 'linear' },
          { time: 1, value: 12, interpolation: 'linear' },
        ],
      },
      {
        name: 'Fade',
        matchName: 'ADBE Opacity',
        keyframes: [
          { time: 0, value: 50, interpolation: 'linear' },
          { time: 1, value: 100, interpolation: 'linear' },
        ],
      },
      {
        name: 'Reverse Gate',
        matchName: 'ADBE Time Remapping',
        propertyName: 'Reverse',
        keyframes: [
          { time: 0, value: 1, interpolation: 'hold' },
          { time: 1, value: 0, interpolation: 'hold' },
        ],
      },
      {
        name: 'Mystery FX',
        matchName: 'UNKNOWN_AE_FX',
        keyframes: [{ time: 0, value: 5, interpolation: 'linear' }],
      },
    ],
  });

  const mid = applySnapshotAtTime(snapshot, 0.5, {
    clipStart: 0,
    clipEnd: 2,
    width: 1080,
    height: 1080,
  });

  assert.equal(mid.scale, 1.25);
  assert.equal(mid.x, 20);
  assert.equal(mid.y, -10);
  assert.equal(mid.rotationDeg, 6);
  assert.equal(mid.opacity, 0.75);
  assert.equal(mid.reverseActive, true);
  assert.equal(mid.sampledVideoTimeSec, 1.5); // reversed inside [0, 2] at t=0.5 -> 2 - 0.5 = 1.5
  assert.equal(mid.warnings.length, 1);
  assert.match(mid.warnings[0].unsupportedReason, /UNKNOWN_AE_FX/);

  // Verify sample preset parses cleanly, triggers flash & chroma at peak t=0.7, and keeps 1 warning
  const sampleEval = applySnapshotAtTime(SAMPLE_AE_SNAPSHOT_JSON, 0.7);
  assert.ok(sampleEval.scale > 1.2);
  assert.equal(sampleEval.chromaShiftPx, 15);
  assert.equal(sampleEval.flashExposure, 0.38);
  assert.ok(sampleEval.appliedEffects.length >= 5);
  assert.equal(sampleEval.warnings.length, 1);
  assert.ok(AE_BUILTIN_SNAPSHOT_PRESETS.pro_warp_reverse.effects.length > 0);
});

test('syncClipsToAudioBeats enforces start=max(0, peak-0.7), end=min(dur, peak+1.8), nearestBeat, and 0.2-0.3s transition', () => {
  const synced = syncClipsToAudioBeats({
    detectedShots: [
      { clipType: 'dribble', peakTime: 0.4, description: 'Early step-over' },
      { clipType: 'shot', peakTime: 3.12, description: 'Long shot' },
      { clipType: 'goal', peakTime: 8.9, description: 'Top corner finish' },
    ],
    beatTimes: [0.5, 1.4, 2.2, 3.05, 5.2, 8.75],
    videoDurationSec: 9.5,
    transitionDurationSec: 0.25,
    appliedPreset: 'pro_warp_reverse',
  });

  assert.equal(synced.length, 3);

  // Clip 1 clamped at 0
  assert.equal(synced[0].start, 0);
  assert.equal(synced[0].end, 2.2); // 0.4 + 1.8
  assert.equal(synced[0].nearestBeat, 0.5);
  assert.equal(synced[0].transitionDurationSec, 0.25);

  // Clip 2 exact -0.7 / +1.8 and nearest beat 3.05
  assert.equal(synced[1].start, 2.42);
  assert.equal(synced[1].end, 4.92);
  assert.equal(synced[1].nearestBeat, 3.05);

  // Clip 3 end clamped to videoDurationSec = 9.5
  assert.equal(synced[2].start, 8.2);
  assert.equal(synced[2].end, 9.5);
  assert.equal(synced[2].nearestBeat, 8.75);
  assert.ok(synced[2].transitionDurationSec >= 0.2 && synced[2].transitionDurationSec <= 0.3);
});

test('parseAePropertySnapshot reads real .ffx binary RIFX, .aepx XML, .jsx, and Lottie JSON files', () => {
  // 1. Binary .ffx RIFX preset buffer
  const ffxText = 'RIFX\x00\x00\x01\x20Egg!ADBE Effect Parade\x00ADBE Scale\x00S_WarpChroma\x00Deep Glow\x00CC Particle World';
  const ffxBytes = new Uint8Array(ffxText.length);
  for (let i = 0; i < ffxText.length; i++) ffxBytes[i] = ffxText.charCodeAt(i);
  const ffxParsed = parseAePropertySnapshot(ffxBytes.buffer, 'Ronaldo_Beat.ffx');
  assert.equal(ffxParsed.snapshot.format, 'ae-property-snapshot');
  assert.ok(ffxParsed.snapshot.effects.some((e) => e.matchName === 'ADBE Scale'));
  assert.ok(ffxParsed.snapshot.effects.some((e) => e.matchName === 'Warp Chroma'));
  assert.ok(ffxParsed.snapshot.effects.some((e) => e.matchName === 'ADBE Glo2'));

  // 2. .aepx XML project
  const aepxXml = `<AfterEffectsProject><Comp width="1080" height="1920"><Effect matchName="ADBE Rotate Z"><key time="0" value="0"/><key time="0.7" value="4"/></Effect></Comp></AfterEffectsProject>`;
  const aepxParsed = parseAePropertySnapshot(aepxXml, 'Edit_Project.aepx');
  assert.equal(aepxParsed.snapshot.compSize?.height, 1920);
  assert.ok(aepxParsed.snapshot.effects.length >= 1);

  // 3. Lottie / Bodymovin JSON
  const lottie = JSON.stringify({
    v: '5.7.0',
    fr: 60,
    ip: 0,
    op: 150,
    w: 1080,
    h: 1080,
    nm: 'Lottie Whip',
    layers: [
      {
        ks: {
          s: {
            k: [
              { t: 0, s: [100, 100] },
              { t: 30, s: [135, 135] },
            ],
          },
          r: {
            k: [
              { t: 0, s: [0] },
              { t: 30, s: [3] },
            ],
          },
        },
      },
    ],
  });
  const lottieParsed = parseAePropertySnapshot(lottie, 'whip.json');
  assert.equal(lottieParsed.snapshot.name, 'Lottie Whip');
  assert.equal(lottieParsed.snapshot.effects.length, 2);
  assert.equal(lottieParsed.snapshot.effects[0].keyframes[1].time, 0.5);

  // 4. ExtendScript .jsx
  const jsx = `var p = layer.property("ADBE Scale"); p.setValueAtTime(0, [100,100]); p.setValueAtTime(0.7, [140,140]);`;
  const jsxParsed = parseAePropertySnapshot(jsx, 'whip.jsx');
  assert.ok(jsxParsed.snapshot.effects.some((e) => e.matchName === 'ADBE Scale'));
});

test('parseAePropertySnapshot extracts real Big-Endian float64 cdat/ldat values from RIFX .ffx and honors disableTransitions', () => {
  // Construct an authentic Adobe RIFX LIST chunk with tdmn + tdsn + ldat (Scale 72 -> 100) + cdat (Rotate -24) + Motion Tile
  const makeChunk = (tag: string, payload: Uint8Array): Uint8Array => {
    const pad = payload.length % 2;
    const out = new Uint8Array(8 + payload.length + pad);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i);
    dv.setUint32(4, payload.length, false);
    out.set(payload, 8);
    return out;
  };
  const makeList = (listType: string, children: Uint8Array[]): Uint8Array => {
    const innerLen = 4 + children.reduce((a, c) => a + c.length, 0);
    const body = new Uint8Array(innerLen);
    for (let i = 0; i < 4; i++) body[i] = listType.charCodeAt(i);
    let offset = 4;
    for (const c of children) {
      body.set(c, offset);
      offset += c.length;
    }
    return makeChunk('LIST', body);
  };
  const strBytes = (s: string) => {
    const b = new Uint8Array(s.length + 1);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  };
  const f64Bytes = (nums: number[]) => {
    const b = new Uint8Array(nums.length * 8);
    const dv = new DataView(b.buffer);
    nums.forEach((n, idx) => dv.setFloat64(idx * 8, n, false));
    return b;
  };

  const scaleProp = makeList('prop', [
    makeChunk('tdmn', strBytes('ADBE Scale')),
    makeChunk('tdsn', strBytes('Scale')),
    makeChunk('ldat', f64Bytes([72, 72, 100, 100])),
  ]);
  const rotProp = makeList('prop', [
    makeChunk('tdmn', strBytes('ADBE Rotate Z')),
    makeChunk('tdsn', strBytes('Rotation')),
    makeChunk('cdat', f64Bytes([-24])),
  ]);
  const tileProp = makeList('prop', [
    makeChunk('tdmn', strBytes('ADBE Tile')),
    makeChunk('tdsn', strBytes('Motion Tile')),
    makeChunk('cdat', f64Bytes([1])),
  ]);

  const innerLen = 4 + scaleProp.length + rotProp.length + tileProp.length;
  const rifxBody = new Uint8Array(8 + innerLen);
  const dvRoot = new DataView(rifxBody.buffer);
  'RIFX'.split('').forEach((ch, i) => (rifxBody[i] = ch.charCodeAt(0)));
  dvRoot.setUint32(4, innerLen, false);
  'Egg!'.split('').forEach((ch, i) => (rifxBody[8 + i] = ch.charCodeAt(0)));
  rifxBody.set(scaleProp, 12);
  rifxBody.set(rotProp, 12 + scaleProp.length);
  rifxBody.set(tileProp, 12 + scaleProp.length + rotProp.length);

  const parsed = parseAePropertySnapshot(rifxBody.buffer, 'ZoomOut_Spin.ffx');
  const scaleEff = parsed.snapshot.effects.find((e) => e.matchName === 'ADBE Scale');
  const rotEff = parsed.snapshot.effects.find((e) => e.matchName === 'ADBE Rotate Z');
  assert.ok(scaleEff);
  assert.deepEqual(scaleEff.keyframes[0].value, [72, 72]);
  assert.deepEqual(scaleEff.keyframes[1].value, [100, 100]);
  assert.ok(rotEff);
  assert.equal(rotEff.keyframes[0].value, -24);

  // Verify applySnapshotAtTime executes zoom-out < 1.0, motionTile=true, and ignores beat transition when disableTransitions=true
  const tf = applySnapshotAtTime(parsed.snapshot, 0, {
    transitionEffect: 'zoom_whip_in',
    transitionProgress: 0.5,
    disableTransitions: true,
  });
  assert.equal(tf.scale, 0.72);
  assert.equal(tf.rotationDeg, -24);
  assert.equal(tf.motionTile, true);
  assert.equal(tf.flashExposure, 0);
  assert.equal(tf.blurAmount, 0);
});

test('parseAePropertySnapshot with strict=true refuses fake rule curves when RIFX binary lacks ldat/cdat and parses multi-property .jsx', () => {
  // 1. RIFX binary .ffx containing effect names only (no cdat/ldat keyframe data)
  const ffxText = 'RIFX\x00\x00\x01\x20Egg!ADBE Effect Parade\x00S_WarpChroma\x00Deep Glow\x00CC Particle World';
  const ffxBytes = new Uint8Array(ffxText.length);
  for (let i = 0; i < ffxText.length; i++) ffxBytes[i] = ffxText.charCodeAt(i);

  const strictParsed = parseAePropertySnapshot(ffxBytes.buffer, 'OpaquePreset.ffx', { strict: true });
  assert.equal(strictParsed.snapshot.format, 'ae-property-snapshot');
  assert.equal(strictParsed.snapshot.strictAeMode, true);
  assert.equal(strictParsed.snapshot.effects.length, 0, 'Strict literal mode must NOT synthesize fake fallback curves');
  assert.ok(
    strictParsed.warnings.some((w) => w.unsupportedReason.includes('Strict Literal Mode')),
    'Strict mode must emit explicit Strict Literal Mode warnings',
  );

  // Non-strict fallback still works for backward compatibility
  const fallbackParsed = parseAePropertySnapshot(ffxBytes.buffer, 'OpaquePreset.ffx', { strict: false });
  assert.ok(fallbackParsed.snapshot.effects.length > 0);

  // 2. Multi-property ExtendScript .jsx extraction under strict=true
  const multiJsx = `
    var sc = layer.property("ADBE Scale");
    sc.setValueAtTime(0, [100, 100]);
    sc.setValueAtTime(0.4, [132, 132]);
    var rot = layer.property("ADBE Rotate Z");
    rot.setValueAtTime(0, 0);
    rot.setValueAtTime(0.4, -12);
  `;
  const jsxParsed = parseAePropertySnapshot(multiJsx, 'MultiProp.jsx', { strict: true });
  assert.equal(jsxParsed.snapshot.strictAeMode, true);
  const scEff = jsxParsed.snapshot.effects.find((e) => e.matchName === 'ADBE Scale');
  const rotEff = jsxParsed.snapshot.effects.find((e) => e.matchName === 'ADBE Rotate Z');
  assert.ok(scEff);
  assert.ok(rotEff);
  assert.deepEqual(scEff.keyframes[1].value, [132, 132]);
  assert.equal(rotEff.keyframes[1].value, -12);
});
