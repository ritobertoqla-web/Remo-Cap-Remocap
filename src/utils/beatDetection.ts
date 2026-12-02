import type {
  AiFootballEffectType,
  BeatDetectionAnalysis,
  BeatSensitivity,
  DetectedBeatPoint,
  SuggestedCutPoint,
} from '../types/studio';

export function formatBeatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${mins}:${rem.toFixed(2).padStart(5, '0')}`;
}

/**
 * Pure deterministic PCM onset & beat-interval detector.
 * Computes short-time frame energy flux, adaptive local peak picking,
 * inter-onset-interval (IOI) BPM estimation, and normalized waveform peaks.
 */
export function analyzeAudioPcmForBeats(params: {
  samples: Float32Array;
  sampleRate: number;
  videoDurationSec?: number;
  sensitivity?: BeatSensitivity;
  maxWaveformBins?: number;
}): BeatDetectionAnalysis {
  const { samples, sampleRate } = params;
  const sensitivity: BeatSensitivity = params.sensitivity || 'balanced';
  const maxBins = Math.max(32, Math.min(200, params.maxWaveformBins || 96));

  const safeRate = Math.max(8000, Math.round(sampleRate || 44100));
  const durationSec = samples.length > 0 ? Number((samples.length / safeRate).toFixed(2)) : 0;

  if (samples.length < safeRate * 0.25) {
    return {
      bpm: 128,
      confidence: 0,
      durationSec,
      waveformPeaks: new Array(maxBins).fill(0.08),
      beats: [],
      suggestedCuts: [],
    };
  }

  // 1. Build waveform peaks for interactive canvas timeline
  const waveformPeaks: number[] = [];
  const binSize = Math.max(1, Math.floor(samples.length / maxBins));
  let globalPeak = 0.0001;
  for (let b = 0; b < maxBins; b++) {
    const start = b * binSize;
    const end = b === maxBins - 1 ? samples.length : Math.min(samples.length, start + binSize);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(samples[i]);
      if (v > peak) peak = v;
    }
    if (peak > globalPeak) globalPeak = peak;
    waveformPeaks.push(peak);
  }
  for (let b = 0; b < waveformPeaks.length; b++) {
    waveformPeaks[b] = Number(Math.max(0.04, waveformPeaks[b] / globalPeak).toFixed(3));
  }

  // 2. Compute onset energy frames (~20ms hop, weighted towards low-frequency punch)
  const hopSize = Math.max(128, Math.round(safeRate * 0.02));
  const winSize = hopSize * 2;
  const frameEnergies: number[] = [];
  const lowBandEnergies: number[] = [];

  let lpState = 0;
  const alpha = 0.14; // simple one-pole low-pass emphasizing kick / bass transients

  for (let start = 0; start + winSize <= samples.length; start += hopSize) {
    let totalSq = 0;
    let lowSq = 0;
    for (let i = start; i < start + winSize; i++) {
      const s = samples[i];
      lpState = lpState + alpha * (s - lpState);
      totalSq += s * s;
      lowSq += lpState * lpState;
    }
    frameEnergies.push(Math.sqrt(totalSq / winSize));
    lowBandEnergies.push(Math.sqrt(lowSq / winSize));
  }

  if (frameEnergies.length < 6) {
    return {
      bpm: 128,
      confidence: 0,
      durationSec,
      waveformPeaks,
      beats: [],
      suggestedCuts: [],
    };
  }

  // 3. Spectral/energy positive flux combining full-band transient + kick punch
  const flux: number[] = [0];
  let maxFlux = 0.00001;
  for (let i = 1; i < frameEnergies.length; i++) {
    const fullDiff = Math.max(0, frameEnergies[i] - frameEnergies[i - 1]);
    const lowDiff = Math.max(0, lowBandEnergies[i] - lowBandEnergies[i - 1]);
    const combined = fullDiff * 0.4 + lowDiff * 1.35;
    flux.push(combined);
    if (combined > maxFlux) maxFlux = combined;
  }

  const normFlux = flux.map((v) => v / maxFlux);

  // Adaptive local mean + sensitivity threshold
  const halfLocal = 10; // +-200ms context window
  const thresholdMul =
    sensitivity === 'dense_phonk' ? 1.25 : sensitivity === 'drops_only' ? 1.85 : 1.5;
  const minPeakFloor =
    sensitivity === 'dense_phonk' ? 0.14 : sensitivity === 'drops_only' ? 0.34 : 0.22;
  const minGapSec =
    sensitivity === 'dense_phonk' ? 0.24 : sensitivity === 'drops_only' ? 0.55 : 0.34;

  const rawPeaks: Array<{ timeSec: number; strength: number; lowRatio: number }> = [];
  let lastAcceptedTime = -10;

  for (let i = 2; i < normFlux.length - 2; i++) {
    const val = normFlux[i];
    if (val < minPeakFloor) continue;
    if (val < normFlux[i - 1] || val < normFlux[i + 1]) continue;

    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - halfLocal); j <= Math.min(normFlux.length - 1, i + halfLocal); j++) {
      sum += normFlux[j];
      count++;
    }
    const localAvg = sum / Math.max(1, count);
    if (val < localAvg * thresholdMul) continue;

    const timeSec = Number(((i * hopSize) / safeRate).toFixed(2));
    if (timeSec - lastAcceptedTime < minGapSec) {
      // Replace previous peak if this nearby peak is noticeably stronger
      const prev = rawPeaks[rawPeaks.length - 1];
      if (prev && val > prev.strength * 1.15) {
        prev.timeSec = timeSec;
        prev.strength = val;
        prev.lowRatio = lowBandEnergies[i] / Math.max(0.0001, frameEnergies[i]);
        lastAcceptedTime = timeSec;
      }
      continue;
    }

    rawPeaks.push({
      timeSec,
      strength: val,
      lowRatio: lowBandEnergies[i] / Math.max(0.0001, frameEnergies[i]),
    });
    lastAcceptedTime = timeSec;
  }

  // 4. Estimate BPM from Inter-Onset Intervals (folded into 75..175 BPM range)
  let bpm = 128;
  let confidence = 35;

  if (rawPeaks.length >= 3) {
    const histogram = new Map<number, number>();
    for (let i = 0; i < rawPeaks.length - 1; i++) {
      for (let j = i + 1; j <= Math.min(rawPeaks.length - 1, i + 4); j++) {
        const dt = rawPeaks[j].timeSec - rawPeaks[i].timeSec;
        if (dt < 0.25 || dt > 1.8) continue;
        let candBpm = 60 / dt;
        while (candBpm < 75) candBpm *= 2;
        while (candBpm > 175) candBpm /= 2;
        const bucket = Math.round(candBpm / 2) * 2;
        const weight = rawPeaks[i].strength + rawPeaks[j].strength;
        histogram.set(bucket, (histogram.get(bucket) || 0) + weight);
      }
    }

    let bestBucket = 128;
    let bestWeight = 0;
    let totalWeight = 0;
    for (const [bucket, weight] of histogram.entries()) {
      totalWeight += weight;
      if (weight > bestWeight) {
        bestWeight = weight;
        bestBucket = bucket;
      }
    }
    if (bestWeight > 0) {
      bpm = bestBucket;
      confidence = Math.min(98, Math.max(45, Math.round((bestWeight / Math.max(0.001, totalWeight)) * 220)));
    }
  }

  // 5. Classify beat intensity ('drop' | 'hit' | 'build' | 'soft')
  const beats: DetectedBeatPoint[] = rawPeaks.map((p, idx) => {
    const strength = Number(Math.min(1, p.strength).toFixed(2));
    let intensity: DetectedBeatPoint['intensity'] = 'hit';
    if (strength >= 0.72 || (strength >= 0.58 && p.lowRatio >= 0.45)) {
      intensity = 'drop';
    } else if (strength >= 0.46) {
      intensity = 'hit';
    } else if (idx > 0 && p.strength > rawPeaks[idx - 1].strength) {
      intensity = 'build';
    } else {
      intensity = 'soft';
    }
    return {
      timeSec: p.timeSec,
      strength,
      intensity,
    };
  });

  const suggestedCuts = suggestCutPointsFromBeats({
    beats,
    bpm,
    audioDurationSec: durationSec,
    videoDurationSec: params.videoDurationSec || Math.max(8, durationSec),
    sensitivity,
  });

  return {
    bpm,
    confidence,
    durationSec,
    waveformPeaks,
    beats,
    suggestedCuts,
  };
}

/**
 * Generates optimal video edit cut points locked to detected audio beats/drops.
 */
export function suggestCutPointsFromBeats(params: {
  beats: DetectedBeatPoint[];
  bpm: number;
  audioDurationSec: number;
  videoDurationSec: number;
  sensitivity?: BeatSensitivity;
}): SuggestedCutPoint[] {
  const { beats, bpm, audioDurationSec, videoDurationSec } = params;
  const sensitivity: BeatSensitivity = params.sensitivity || 'balanced';
  const safeVideoDur = Math.max(2, Number(videoDurationSec) || 10);
  const safeAudioDur = Math.max(2, Math.min(42, Number(audioDurationSec) || 16));

  const minCutSpacingSec =
    sensitivity === 'dense_phonk' ? 0.68 : sensitivity === 'drops_only' ? 1.35 : 0.92;
  const maxCuts = sensitivity === 'dense_phonk' ? 12 : sensitivity === 'drops_only' ? 6 : 9;

  // Prefer strong drops & hits when filtering beats into clean cut points
  const filtered: DetectedBeatPoint[] = [];
  for (const beat of beats) {
    if (beat.timeSec > safeAudioDur - 0.5) break;
    if (sensitivity === 'drops_only' && beat.intensity !== 'drop' && beat.strength < 0.6) {
      continue;
    }
    const prev = filtered[filtered.length - 1];
    if (!prev) {
      filtered.push(beat);
      continue;
    }
    if (beat.timeSec - prev.timeSec >= minCutSpacingSec) {
      filtered.push(beat);
    } else if (beat.strength > prev.strength * 1.18 && filtered.length > 0) {
      // Upgrade previous pending beat if a much stronger drop lands slightly later
      if (filtered.length === 1 || beat.timeSec - filtered[filtered.length - 2].timeSec >= minCutSpacingSec) {
        filtered[filtered.length - 1] = beat;
      }
    }
    if (filtered.length >= maxCuts) break;
  }

  // Fallback synthetic beat grid from BPM if track is ultra-ambient or short
  if (filtered.length < 3) {
    const beatPeriod = 60 / Math.max(70, Math.min(180, bpm || 128));
    const step = beatPeriod * (sensitivity === 'dense_phonk' ? 1.5 : 2);
    filtered.length = 0;
    for (let t = 0.4; t < Math.min(safeAudioDur - 0.5, 24) && filtered.length < maxCuts; t += step) {
      filtered.push({
        timeSec: Number(t.toFixed(2)),
        strength: filtered.length % 2 === 1 ? 0.78 : 0.55,
        intensity: filtered.length % 2 === 1 ? 'drop' : 'hit',
      });
    }
  }

  const cuts: SuggestedCutPoint[] = [];
  const totalCuts = filtered.length;
  const sliceSpan = safeVideoDur / Math.max(1, totalCuts);

  const effectCycle: AiFootballEffectType[] = [
    'zoom_whip_in',
    'warp_chroma',
    'deep_glow_hit',
    'zoom_whip_out',
    'shake_warp',
    'rgb_glitch',
  ];

  for (let i = 0; i < totalCuts; i++) {
    const b = filtered[i];
    const nextBeat = filtered[i + 1]?.timeSec ?? Math.min(safeAudioDur, b.timeSec + 2.0);
    const beatWindow = Math.max(0.75, Math.min(3.4, nextBeat - b.timeSec));

    const vStart = Number(Math.max(0, Math.min(safeVideoDur - 0.9, i * sliceSpan)).toFixed(2));
    const suggestedSpeed =
      b.intensity === 'drop'
        ? 0.56
        : b.intensity === 'build'
          ? 1.75
          : b.intensity === 'hit'
            ? 1.25
            : 1.0;

    // Schedule clean reverse rebound anticipation cuts on select pre-drop or mid-edit beats
    const nextIsDrop = filtered[i + 1]?.intensity === 'drop';
    const reverseDirection: SuggestedCutPoint['reverseDirection'] =
      nextIsDrop && i > 0 && b.intensity !== 'drop'
        ? 'reverse'
        : i > 2 && i % 5 === 4 && b.intensity === 'hit'
          ? 'boomerang'
          : 'forward';

    const spanMultiplier = reverseDirection === 'boomerang' ? 0.5 : 1;
    const neededSourceSpan = Math.max(
      0.7,
      Math.min(reverseDirection === 'boomerang' ? 2.0 : 4.2, beatWindow * suggestedSpeed * spanMultiplier),
    );
    const vEnd = Number(Math.min(safeVideoDur, vStart + neededSourceSpan).toFixed(2));

    const effect: AiFootballEffectType =
      b.intensity === 'drop'
        ? sensitivity === 'dense_phonk'
          ? 'warp_chroma'
          : i % 2 === 0
            ? 'warp_chroma'
            : 'deep_glow_hit'
        : b.intensity === 'hit'
          ? i % 2 === 0
            ? 'zoom_whip_in'
            : 'shake_warp'
          : b.intensity === 'build'
            ? 'zoom_whip_out'
            : effectCycle[i % effectCycle.length];

    const label =
      reverseDirection === 'reverse'
        ? 'Reverse Rebound · Pre-Drop Whip'
        : reverseDirection === 'boomerang'
          ? 'Boomerang Echo · Beat Hit'
          : b.intensity === 'drop'
            ? 'Bass Drop · Warp Chroma & 60fps Slow-Mo'
            : b.intensity === 'build'
              ? 'Rhythm Buildup · Zoom Whip'
              : b.intensity === 'hit'
                ? 'Beat Transient · Deep Glow / Shake'
                : 'Smooth Flow Beat';

    cuts.push({
      id: `cut-${i + 1}-${Math.round(b.timeSec * 100)}`,
      index: i + 1,
      beatTimeSec: b.timeSec,
      videoStartSec: vStart,
      videoEndSec: Math.max(Number((vStart + 0.65).toFixed(2)), vEnd),
      suggestedSpeed,
      reverseDirection,
      suggestedEffect: effect,
      intensity: b.intensity,
      confidence: Math.min(99, Math.max(62, Math.round(b.strength * 100))),
      label,
      enabled: true,
    });
  }

  return cuts;
}
