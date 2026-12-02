import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAudioPcmForBeats,
  formatBeatTime,
  suggestCutPointsFromBeats,
} from './beatDetection';

function generateSyntheticBeatTrack(bpm: number, durationSec: number, sampleRate = 22050): Float32Array {
  const totalSamples = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(totalSamples);
  const beatIntervalSec = 60 / bpm;

  for (let beatIdx = 0; beatIdx * beatIntervalSec < durationSec - 0.1; beatIdx++) {
    const startSample = Math.round(beatIdx * beatIntervalSec * sampleRate);
    const burstLen = Math.round(0.09 * sampleRate);
    const amp = beatIdx % 4 === 0 ? 0.95 : 0.65;
    for (let j = 0; j < burstLen && startSample + j < totalSamples; j++) {
      const env = Math.exp(-j / (0.025 * sampleRate));
      samples[startSample + j] = amp * env * Math.sin((2 * Math.PI * 65 * j) / sampleRate);
    }
  }
  return samples;
}

test('analyzeAudioPcmForBeats detects accurate BPM, beats, waveform peaks, and optimal cuts on 120 BPM track', () => {
  const pcm = generateSyntheticBeatTrack(120, 8.0);
  const analysis = analyzeAudioPcmForBeats({
    samples: pcm,
    sampleRate: 22050,
    videoDurationSec: 10.0,
    sensitivity: 'balanced',
  });

  assert.equal(analysis.durationSec, 8);
  assert.equal(analysis.waveformPeaks.length, 96);
  assert.ok(analysis.bpm >= 114 && analysis.bpm <= 126, `Expected ~120 BPM, got ${analysis.bpm}`);
  assert.ok(analysis.beats.length >= 6, `Expected >= 6 beats, got ${analysis.beats.length}`);
  assert.ok(analysis.suggestedCuts.length >= 4, `Expected >= 4 suggested cuts, got ${analysis.suggestedCuts.length}`);

  for (const cut of analysis.suggestedCuts) {
    assert.ok(cut.videoStartSec >= 0 && cut.videoEndSec <= 10.0);
    assert.ok(cut.videoEndSec > cut.videoStartSec);
    assert.equal(cut.enabled, true);
  }
});

test('suggestCutPointsFromBeats adapts cut density for dense_phonk vs drops_only sensitivity', () => {
  const pcm = generateSyntheticBeatTrack(140, 10.0);
  const dense = analyzeAudioPcmForBeats({
    samples: pcm,
    sampleRate: 22050,
    videoDurationSec: 12.0,
    sensitivity: 'dense_phonk',
  });
  const drops = analyzeAudioPcmForBeats({
    samples: pcm,
    sampleRate: 22050,
    videoDurationSec: 12.0,
    sensitivity: 'drops_only',
  });

  assert.ok(dense.suggestedCuts.length >= drops.suggestedCuts.length);
  assert.equal(formatBeatTime(2.5), '0:02.50');
  assert.equal(formatBeatTime(65.12), '1:05.12');
});

test('suggestCutPointsFromBeats falls back cleanly on silent/short audio without crashing and suggests pro AE cuts', () => {
  const silent = new Float32Array(22050 * 4);
  const analysis = analyzeAudioPcmForBeats({
    samples: silent,
    sampleRate: 22050,
    videoDurationSec: 8.0,
  });

  assert.equal(analysis.beats.length, 0);
  assert.ok(analysis.suggestedCuts.length >= 3);

  const synthetic = suggestCutPointsFromBeats({
    beats: [
      { timeSec: 0.5, strength: 0.55, intensity: 'build' },
      { timeSec: 1.5, strength: 0.62, intensity: 'hit' },
      { timeSec: 2.6, strength: 0.92, intensity: 'drop' },
      { timeSec: 3.7, strength: 0.65, intensity: 'hit' },
    ],
    bpm: 132,
    audioDurationSec: 10,
    videoDurationSec: 8,
  });
  assert.equal(synthetic.length, 4);
  assert.equal(synthetic[1].reverseDirection, 'reverse');
  assert.ok(['warp_chroma', 'deep_glow_hit'].includes(synthetic[2].suggestedEffect));
});
