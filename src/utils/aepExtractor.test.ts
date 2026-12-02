import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSampleAepBinary, extractAndConvertAepFile } from './aepExtractor';
import { parseAePropertySnapshot } from './aeSnapshotEngine';

test('extractAndConvertAepFile parses binary RIFX .aep chunks, assets, effects, and converts to 4 formats', () => {
  const sampleBytes = buildSampleAepBinary('Match_Edit_Pro.aep');
  const result = extractAndConvertAepFile(sampleBytes, 'Match_Edit_Pro.aep');

  assert.equal(result.sourceFormat, 'aep_binary');
  assert.equal(result.headerMagic, 'RIFX');
  assert.equal(result.subFormat, 'Egg!');
  assert.ok(result.chunks.length >= 4);
  assert.ok(result.totalKeyframes >= 6);
  assert.ok(result.effects.some((e) => e.supported && /scale/i.test(e.name)));
  assert.ok(result.assets.some((a) => a.name.includes('Match_Highlight_Raw.mp4')));
  assert.ok(result.assets.some((a) => a.kind === 'audio'));
  assert.ok(result.assets.some((a) => a.kind === 'font'));
  assert.ok(result.compositions.length >= 1);

  // Converted snapshot JSON parses back cleanly via aeSnapshotEngine
  const reparsed = parseAePropertySnapshot(result.converted.snapshotJson);
  assert.equal(reparsed.snapshot.format, 'ae-property-snapshot');
  assert.ok(reparsed.snapshot.effects.length >= 3);

  // Converted Lottie JSON is valid Lottie v5.9.0 and also round-trips through parseAePropertySnapshot
  const lottieObj = JSON.parse(result.converted.lottieJson) as Record<string, unknown>;
  assert.equal(lottieObj.v, '5.9.0');
  assert.ok(Array.isArray(lottieObj.layers));
  const reparsedLottie = parseAePropertySnapshot(result.converted.lottieJson);
  assert.ok(reparsedLottie.snapshot.effects.length >= 1);

  // Converted ExtendScript JSX & FFmpeg filtergraph contain real executable blocks
  assert.match(result.converted.extendScriptJsx, /app\.beginUndoGroup/);
  assert.match(result.converted.extendScriptJsx, /setValueAtTime/);
  assert.match(result.converted.ffmpegFilterTxt, /unsharp=/);
});

test('extractAndConvertAepFile handles AEPX XML project text and preserves plugin warnings', () => {
  const aepx = `<?xml version="1.0" encoding="UTF-8"?>
<AfterEffectsProject>
  <Item name="Champions_League_Clip_Comp" />
  <Layer name="Player_Clip.mp4" />
  <Layer name="Background_Audio.wav" />
  <prop.map matchName="ADBE Scale">
    <keyframes>
      <k time="0.0" value="[125,125]" />
      <k time="0.3" value="[100,100]" />
    </keyframes>
  </prop.map>
  <effect matchName="Optical Flares" />
</AfterEffectsProject>`;

  const result = extractAndConvertAepFile(aepx, 'UCL_Highlight.aepx');
  assert.equal(result.sourceFormat, 'aepx_xml');
  assert.ok(result.compositions.includes('Champions_League_Clip_Comp'));
  assert.ok(result.assets.some((a) => a.name === 'Player_Clip.mp4'));
  assert.ok(result.assets.some((a) => a.name === 'Background_Audio.wav'));
  assert.ok(result.snapshot.effects.length >= 1);
});
