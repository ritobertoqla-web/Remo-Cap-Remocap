import type { BeatDetectionAnalysis, BeatSensitivity } from '../types/studio';
import { analyzeAudioPcmForBeats } from './beatDetection';

export async function decodeAudioFileToMonoPcm(file: File): Promise<{
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
}> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const numChannels = Math.max(1, audioBuffer.numberOfChannels);
    const length = audioBuffer.length;
    const mono = new Float32Array(length);

    for (let ch = 0; ch < numChannels; ch++) {
      const channelData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += channelData[i] / numChannels;
      }
    }

    return {
      samples: mono,
      sampleRate: audioBuffer.sampleRate,
      durationSec: Number(audioBuffer.duration.toFixed(2)),
    };
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

export async function analyzeUploadedSongBeats(params: {
  file: File;
  videoDurationSec?: number;
  sensitivity?: BeatSensitivity;
}): Promise<{
  analysis: BeatDetectionAnalysis;
  pcm: { samples: Float32Array; sampleRate: number; durationSec: number };
}> {
  const pcm = await decodeAudioFileToMonoPcm(params.file);
  const analysis = analyzeAudioPcmForBeats({
    samples: pcm.samples,
    sampleRate: pcm.sampleRate,
    videoDurationSec: params.videoDurationSec,
    sensitivity: params.sensitivity || 'balanced',
  });
  return { analysis, pcm };
}
