import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TOPAZ_SETTINGS,
  buildTopazFfmpegPlan,
  exportTopazPresetJson,
  parseTopazPresetFile,
  resolveTopazOutputDimensions,
  sanitizeTopazSettings,
} from './topazEngine';

test('sanitizeTopazSettings clamps numeric bounds and normalizes model IDs', () => {
  const s = sanitizeTopazSettings({
    model: 'proteus' as never,
    sharpen: 160,
    revertCompression: -15,
    recoverOriginalDetail: 42.6,
    crf: 40,
    targetFps: 60,
    interpolationModel: 'none',
  });
  assert.equal(s.model, 'prob-4');
  assert.equal(s.sharpen, 100);
  assert.equal(s.revertCompression, 0);
  assert.equal(s.recoverOriginalDetail, 43);
  assert.equal(s.crf, 24);
  assert.equal(s.targetFps, 60);
  assert.equal(s.interpolationModel, 'apo-8');
});

test('parseTopazPresetFile imports official Topaz JSON preset with filters array', () => {
  const topazJson = JSON.stringify({
    name: 'Pro Football 4K Proteus',
    filters: [
      {
        id: 'enhancement',
        filter: 'tvai_up',
        model: 'prob-4',
        scale: 2,
        compression: 0.42,
        details: 0.56,
        sharpen: 0.68,
        noise: 0.25,
        halo: 0.14,
        blur: 0.22,
        blend: 0.18,
      },
      {
        id: 'interpolation',
        filter: 'tvai_fi',
        model: 'apo-8',
        fps: 60,
      },
      {
        id: 'stabilization',
        filter: 'tvai_stb',
        enabled: true,
        strength: 0.45,
      },
      {
        id: 'grain',
        enabled: true,
        amount: 3,
        size: 2,
      },
    ],
    output: {
      codec: 'h265',
      crf: 15,
    },
  });

  const parsed = parseTopazPresetFile('pro-football.json', topazJson);
  assert.equal(parsed.info.sourceFormat, 'topaz_json_preset');
  assert.equal(parsed.settings.presetName, 'Pro Football 4K Proteus');
  assert.equal(parsed.settings.model, 'prob-4');
  assert.equal(parsed.settings.resolutionPreset, '2x');
  assert.equal(parsed.settings.revertCompression, 42);
  assert.equal(parsed.settings.recoverDetail, 56);
  assert.equal(parsed.settings.sharpen, 68);
  assert.equal(parsed.settings.reduceNoise, 25);
  assert.equal(parsed.settings.dehalo, 14);
  assert.equal(parsed.settings.antiAliasDeblur, 22);
  assert.equal(parsed.settings.recoverOriginalDetail, 18);
  assert.equal(parsed.settings.targetFps, 60);
  assert.equal(parsed.settings.interpolationModel, 'apo-8');
  assert.equal(parsed.settings.stabilizeEnabled, true);
  assert.equal(parsed.settings.grainEnabled, true);
  assert.equal(parsed.settings.grainAmount, 3);
  assert.equal(parsed.settings.codec, 'h265');
  assert.equal(parsed.settings.crf, 15);
});

test('parseTopazPresetFile imports real Topaz Video AI FFmpeg tvai_up CLI command', () => {
  const cliCmd =
    'ffmpeg -i input.mp4 -vf "tvai_up=model=iris-3:scale=2:w=3840:h=2160:compression=0.55:details=0.62:blur=0.35:noise=0.40:halo=0.18:sharpen=0.72:blend=0.20,tvai_fi=model=chr-2:fps=60" -c:v libx265 -crf 14 output.mp4';

  const parsed = parseTopazPresetFile('topaz-export-cmd.txt', cliCmd);
  assert.equal(parsed.info.sourceFormat, 'topaz_cli_command');
  assert.equal(parsed.settings.model, 'iris-3');
  assert.equal(parsed.settings.resolutionPreset, '4k_uhd');
  assert.equal(parsed.settings.revertCompression, 55);
  assert.equal(parsed.settings.recoverDetail, 62);
  assert.equal(parsed.settings.antiAliasDeblur, 35);
  assert.equal(parsed.settings.reduceNoise, 40);
  assert.equal(parsed.settings.dehalo, 18);
  assert.equal(parsed.settings.sharpen, 72);
  assert.equal(parsed.settings.recoverOriginalDetail, 20);
  assert.equal(parsed.settings.targetFps, 60);
  assert.equal(parsed.settings.interpolationModel, 'chr-2');
  assert.equal(parsed.settings.codec, 'h265');
  assert.equal(parsed.settings.crf, 14);
});

test('exportTopazPresetJson round-trips identically through parseTopazPresetFile', () => {
  const custom = sanitizeTopazSettings({
    ...DEFAULT_TOPAZ_SETTINGS,
    presetName: 'My Custom Topaz',
    model: 'nyx-3',
    resolutionPreset: '4k_uhd',
    revertCompression: 48,
    recoverDetail: 64,
    sharpen: 71,
    reduceNoise: 52,
    dehalo: 24,
    antiAliasDeblur: 31,
    recoverOriginalDetail: 22,
    targetFps: 60,
    interpolationModel: 'apo-8',
    stabilizeEnabled: true,
    stabilizeStrength: 55,
    grainEnabled: true,
    grainAmount: 4,
    grainSize: 3,
    codec: 'h265',
    crf: 15,
    faceRecoveryEnabled: false,
    faceRecoveryStrength: 62,
  });

  const jsonStr = exportTopazPresetJson(custom);
  const reimported = parseTopazPresetFile('my-custom.json', jsonStr);
  assert.deepEqual(reimported.settings, custom);
});

test('parseTopazPresetFile rejects HTML or unrelated JSON safely', () => {
  assert.throws(
    () => parseTopazPresetFile('bad.html', '<html><body>hello</body></html>'),
    /HTML webpage/,
  );
  assert.throws(
    () => parseTopazPresetFile('unrelated.json', '{"foo":"bar"}'),
    /recognized Topaz Video AI parameters/,
  );
});

test('buildTopazFfmpegPlan produces real FFmpeg filters without darkening shadows and exposes neural face recovery settings', () => {
  assert.deepEqual(resolveTopazOutputDimensions(1280, 720, '4k_uhd'), {
    width: 3840,
    height: 2160,
  });
  assert.deepEqual(resolveTopazOutputDimensions(1080, 1080, '1080p'), {
    width: 1080,
    height: 1080,
  });
  assert.deepEqual(resolveTopazOutputDimensions(720, 1280, '2x'), {
    width: 1440,
    height: 2560,
  });

  const plan = buildTopazFfmpegPlan(
    {
      ...DEFAULT_TOPAZ_SETTINGS,
      model: 'nyx-3',
      resolutionPreset: '2k_qhd',
      revertCompression: 50,
      recoverDetail: 60,
      sharpen: 70,
      reduceNoise: 55,
      dehalo: 20,
      antiAliasDeblur: 30,
      recoverOriginalDetail: 25,
      targetFps: 60,
      interpolationModel: 'apo-8',
      stabilizeEnabled: true,
      stabilizeStrength: 60,
      grainEnabled: true,
      grainAmount: 3,
      grainSize: 2,
      codec: 'h265',
      crf: 15,
      faceRecoveryEnabled: true,
      faceRecoveryStrength: 85,
    },
    { width: 1280, height: 720, fps: 30, durationSec: 8 },
  );

  assert.equal(plan.outWidth, 2560);
  assert.equal(plan.outHeight, 1440);
  assert.equal(plan.needsTwoPassStab, true);
  assert.equal(plan.usedOriginalDetailBlend, true);
  assert.equal(plan.faceRecoveryEnabled, true);
  assert.equal(plan.faceRecoveryStrength, 85);
  assert.equal(plan.codec, 'h265');

  const graph = plan.buildFilterGraph('/tmp/stab.trf');
  assert.equal(graph.useFilterComplex, true);
  assert.equal(graph.outputPad, '[vout]');
  assert.match(graph.graphString, /vidstabtransform=/);
  assert.match(graph.graphString, /atadenoise=/);
  assert.match(graph.graphString, /hqdn3d=/);
  assert.match(graph.graphString, /gradfun=/);
  assert.match(graph.graphString, /scale=2560:1440:/);
  assert.match(graph.graphString, /cas=strength=/);
  assert.match(graph.graphString, /unsharp=3:3:/);
  assert.match(graph.graphString, /unsharp=7:7:/);
  assert.match(graph.graphString, /minterpolate=fps=60:mi_mode=mci/);
  assert.match(graph.graphString, /noise=alls=/);
  assert.match(graph.graphString, /mix=inputs=2:weights=/);
  assert.equal(/lutyuv=.*lt\(val,90\)/.test(graph.graphString), false);
});
