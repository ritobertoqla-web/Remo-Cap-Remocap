export type JobStatus = 'pending' | 'processing' | 'completed';

export type IntakeMode = 'auto' | 'open' | 'closed';

export type TrackingStage = 'waiting_timer' | 'awaiting_specialist' | 'ready';

export type SupportedLanguage = 'en' | 'ar' | 'es' | 'fr' | 'de' | 'tr';

export type AppSectionId =
  | 'home'
  | 'before-after'
  | 'submit-video'
  | 'reserve-video'
  | 'track-order'
  | 'community'
  | 'owner-chat'
  | 'download-app';

export type NeonColorId = 'amber' | 'cyan' | 'violet' | 'emerald' | 'rose' | 'blue';
export type FontStyleId = 'outfit' | 'grotesk' | 'syne' | 'orbitron' | 'cairo';
export type DecorPatternId = 'clean' | 'grid' | 'aurora' | 'scanlines';
export type GlowLevel = 'matte' | 'subtle' | 'vivid';
export type CornerStyleId = 'rounded' | 'sharp' | 'cinema';

export interface StudioThemeConfig {
  neon: NeonColorId;
  font: FontStyleId;
  decor: DecorPatternId;
  glow: GlowLevel;
  corners: CornerStyleId;
}

export interface VideoFileMeta {
  fileName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  durationSec?: number;
  qualityLabel: string;
  uploadedAt: number;
}

export interface SenderProfileSummary {
  id: string;
  username: string;
  displayName: string;
  country: string;
  avatarUrl: string | null;
  isVip: boolean;
}

export interface EnhancementJob {
  id: string;
  personCode: string;
  userId?: string;
  senderUsername?: string;
  senderName: string;
  country: string;
  clientNotes: string;
  sharpenEnabled: boolean;
  sharpenPercent: number;
  status: JobStatus;
  submittedAt: number;
  unlockAt: number;
  completedAt?: number;
  adminNotes?: string;
  originalFile: VideoFileMeta;
  enhancedFile?: VideoFileMeta;
  senderProfile?: SenderProfileSummary | null;
}

export interface PublicTrackingResponse {
  id: string;
  personCode: string;
  senderName: string;
  senderUsername?: string;
  country: string;
  clientNotes: string;
  sharpenEnabled: boolean;
  sharpenPercent: number;
  status: JobStatus;
  submittedAt: number;
  unlockAt: number;
  serverNow: number;
  stage: TrackingStage;
  canRevealResult: boolean;
  remainingWaitMs: number;
  mediaToken?: string;
  originalFile: {
    fileName: string;
    sizeBytes: number;
    width?: number;
    height?: number;
    durationSec?: number;
    qualityLabel: string;
  };
  enhancedFile?: {
    fileName: string;
    sizeBytes: number;
    width?: number;
    height?: number;
    durationSec?: number;
    qualityLabel: string;
    completedAt?: number;
    adminNotes?: string;
  };
}

export interface IntakeWindowStatus {
  isOpen: boolean;
  mode: IntakeMode;
  reason: 'scheduled_open' | 'scheduled_closed' | 'override_open' | 'override_closed';
  msUntilTransition: number;
  formattedTransition: string;
  windowLabel: string;
}

export interface ChatMessage {
  id: string;
  sender: 'client' | 'owner';
  text: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  userId?: string;
  clientName: string;
  personCode?: string;
  country: string;
  createdAt: number;
  updatedAt: number;
  unreadByOwner: number;
  messages: ChatMessage[];
  senderProfile?: SenderProfileSummary | null;
}

export type BookingStatus = 'queued' | 'confirmed' | 'completed';

export interface VideoBooking {
  id: string;
  bookingCode: string;
  userId?: string;
  name: string;
  country: string;
  contactInfo: string;
  videoTitle: string;
  resolutionNote: string;
  sharpenPercent: number;
  notes: string;
  status: BookingStatus;
  adminReply?: string;
  createdAt: number;
  updatedAt: number;
  senderProfile?: SenderProfileSummary | null;
}

export interface UserProfilePublic {
  id: string;
  username: string;
  displayName: string;
  country: string;
  avatarUrl: string | null;
  isVip: boolean;
  videosSubmitted: number;
  bookingsCount: number;
  messagesCount: number;
  usageScore: number;
  createdAt: number;
}

export type StudioView =
  | 'home'
  | 'ai-upscale'
  | 'ai-edit'
  | 'aep-converter'
  | 'submit'
  | 'results'
  | 'reserve'
  | 'community'
  | 'chat'
  | 'public-chat'
  | 'app';

export type AiUpscaleTarget =
  | 'native_master'
  | '2k_qhd'
  | '4k_uhd'
  | '60fps_smooth';

export interface AiUpscaleAnalysis {
  sceneSummary: string;
  detectedIssues: string[];
  recommendedDenoise: number;
  recommendedSharpen: number;
  recommendedTarget: AiUpscaleTarget;
  preserveNaturalColorsNote: string;
  aiTechnicalPlan: string;
}

export type AiFootballMomentType =
  | 'goal'
  | 'shot'
  | 'dribble'
  | 'skill_move'
  | 'tackle'
  | 'pass'
  | 'sprint'
  | 'celebration'
  | 'crowd'
  | 'buildup';

export type AiFootballEffectType =
  | 'warp_chroma'
  | 'zoom_whip_in'
  | 'zoom_whip_out'
  | 'deep_glow_hit'
  | 'shake_warp'
  | 'zoom_punch'
  | 'flash_impact'
  | 'camera_shake'
  | 'rgb_glitch'
  | 'whip_pan'
  | 'smooth_dissolve';

export type AiReverseDirection = 'forward' | 'reverse' | 'boomerang';

export type AiEditStyle =
  | 'viral_beat_montage'
  | 'pro_warp_reverse'
  | 'after_effects_sync'
  | 'twixtor_velocity'
  | 'aggressive_phonk';

export interface VisualShotRange {
  shotIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
  source: 'scene_cut' | 'action_window';
}

export type AiEditAspect = 'original' | '9:16' | '16:9' | '1:1';

export interface AiDetectedMoment {
  startSec: number;
  endSec: number;
  momentType: AiFootballMomentType;
  description: string;
  importanceScore: number;
  suggestedAction: string;
}

export interface AiBeatMarker {
  timeSec: number;
  intensity: 'soft' | 'build' | 'drop' | 'hit';
  label: string;
}

export type AeInterpolationType = 'linear' | 'bezier' | 'hold';

export interface AeKeyframe {
  time: number;
  value: number | number[];
  interpolation: AeInterpolationType;
  easeOut?: [number, number];
  easeIn?: [number, number];
}

export interface AeSnapshotPropertyTrack {
  name: string;
  matchName: string;
  keyframes: AeKeyframe[];
}

export interface AeSnapshotEffect {
  id?: string;
  name: string;
  matchName: string;
  propertyName?: string;
  enabled?: boolean;
  keyframes: AeKeyframe[];
  properties?: AeSnapshotPropertyTrack[];
}

export interface AePropertySnapshot {
  format: 'ae-property-snapshot';
  name?: string;
  presetId?: string;
  origin: [number, number];
  compSize?: { width: number; height: number };
  durationSec?: number;
  strictAeMode?: boolean;
  pureSnapshotOnly?: boolean;
  effects: AeSnapshotEffect[];
}

export interface AeUnsupportedPropertyWarning {
  effectName: string;
  matchName: string;
  propertyName?: string;
  unsupportedReason: string;
}

export interface AppliedEffectAtPeak {
  effectName: string;
  matchName: string;
  property: string;
  valueAtPeak: number | number[] | boolean | string;
}

export interface SnapshotFrameTransform {
  timeSec: number;
  scale: number;
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
  rotationDeg: number;
  opacity: number;
  reverseActive: boolean;
  reverseWindow?: { startSec: number; endSec: number };
  sampledVideoTimeSec: number;
  blurAmount: number;
  flashExposure: number;
  chromaShiftPx: number;
  glowIntensity: number;
  opticsFov?: number;
  motionTile?: boolean;
  origin: [number, number];
  appliedEffects: AppliedEffectAtPeak[];
  warnings: AeUnsupportedPropertyWarning[];
}

export interface ManualClipCut {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
  speedMultiplier: number;
  reverseDirection: AiReverseDirection;
  applyAeFile?: boolean;
}

export interface SyncedBeatClip {
  index: number;
  clipType: string;
  start: number;
  end: number;
  peakTime: number;
  nearestBeat: number;
  beatOffsetSec: number;
  transitionDurationSec: number;
  transitionType: string;
  speedMultiplier: number;
  reverseDirection: AiReverseDirection;
  effect: AiFootballEffectType;
  appliedPreset: string;
  description?: string;
}

export interface ExportQualitySettings {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  crf: number;
  singlePass: boolean;
  qualityPreEnhanced: boolean;
  denoiseStrength: number;
  sharpenStrength: number;
  audioSynced: boolean;
}

export interface ClipDebugLog {
  clipIndex: number;
  clipType: string;
  start: number;
  end: number;
  peakTime: number;
  nearestBeat: number;
  transitionDurationSec: number;
  appliedPreset: string;
  warnings: AeUnsupportedPropertyWarning[];
  exportSettings: ExportQualitySettings;
  appliedEffectsAtPeak: AppliedEffectAtPeak[];
}

export interface AiEditSegment {
  index: number;
  sourceStartSec: number;
  sourceEndSec: number;
  speedMultiplier: number;
  reverseDirection?: AiReverseDirection;
  effect: AiFootballEffectType;
  transition: string;
  beatTimeSec: number;
  aiReason: string;
  clipType?: string;
  peakTimeSec?: number;
  nearestBeatSec?: number;
  transitionDurationSec?: number;
  appliedPreset?: string;
}

export type BeatSensitivity = 'balanced' | 'dense_phonk' | 'drops_only';

export interface DetectedBeatPoint {
  timeSec: number;
  strength: number; // 0..1 normalized onset strength
  intensity: 'soft' | 'build' | 'hit' | 'drop';
}

export interface SuggestedCutPoint {
  id: string;
  index: number;
  beatTimeSec: number;
  videoStartSec: number;
  videoEndSec: number;
  suggestedSpeed: number;
  reverseDirection?: AiReverseDirection;
  suggestedEffect: AiFootballEffectType;
  intensity: 'soft' | 'build' | 'hit' | 'drop';
  confidence: number; // 0..100
  label: string;
  enabled: boolean;
}

export interface BeatDetectionAnalysis {
  bpm: number;
  confidence: number; // 0..100
  durationSec: number;
  waveformPeaks: number[]; // 0..1 normalized peaks across track duration
  beats: DetectedBeatPoint[];
  suggestedCuts: SuggestedCutPoint[];
}

export interface AiFootballEditPlan {
  videoSummary: string;
  songVibe: string;
  bpmEstimate: number;
  detectedMoments: AiDetectedMoment[];
  beatMarkers: AiBeatMarker[];
  editSegments: AiEditSegment[];
  appliedSnapshotName?: string;
  syncedClips?: SyncedBeatClip[];
  snapshotWarnings?: AeUnsupportedPropertyWarning[];
  exportSettings?: ExportQualitySettings;
  debugLogs?: ClipDebugLog[];
}

export type AiJobType = 'upscale' | 'football_edit';

export type AiJobStatus =
  | 'queued'
  | 'analyzing_ai'
  | 'rendering_ffmpeg'
  | 'completed'
  | 'failed';

export interface AiMediaMeta {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  bitRate?: number;
  qualityLabel: string;
}

export interface AiStudioJobPublic {
  id: string;
  type: AiJobType;
  status: AiJobStatus;
  progressPct: number;
  stageLabel: string;
  createdAt: number;
  completedAt?: number;
  error?: string;
  upscaleTarget?: AiUpscaleTarget;
  editStyle?: AiEditStyle;
  editAspect?: AiEditAspect;
  inputVideo: AiMediaMeta;
  inputAudio?: AiMediaMeta;
  outputVideo?: AiMediaMeta;
  upscaleAnalysis?: AiUpscaleAnalysis;
  footballPlan?: AiFootballEditPlan;
  jobToken?: string;
}

export interface PublicChatMessage {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  country: string;
  avatarUrl: string | null;
  isVip: boolean;
  text: string;
  replyTo?: {
    id: string;
    displayName: string;
    text: string;
  };
  createdAt: number;
}

export interface AepChunkSummary {
  tag: string;
  count: number;
  totalBytes: number;
  sample?: string;
}

export interface AepExtractedAsset {
  name: string;
  kind: 'footage' | 'audio' | 'image' | 'font';
}

export interface AepExtractedEffectInfo {
  name: string;
  matchName: string;
  propertyName: string;
  supported: boolean;
  kind: string;
  keyframeCount: number;
  keyframes: AeKeyframe[];
}

export interface AepConversionOutputs {
  snapshotJson: string;
  lottieJson: string;
  extendScriptJsx: string;
  ffmpegFilterTxt: string;
}

export interface AepExtractionResult {
  fileName: string;
  fileSizeBytes: number;
  sourceFormat:
    | 'aep_binary'
    | 'ffx_binary'
    | 'aepx_xml'
    | 'jsx_script'
    | 'lottie_json'
    | 'snapshot_json'
    | 'unknown';
  headerMagic?: string;
  subFormat?: string;
  compSize: { width: number; height: number };
  durationSec: number;
  fps: number;
  compositions: string[];
  layers: string[];
  assets: AepExtractedAsset[];
  expressionsCount: number;
  chunks: AepChunkSummary[];
  effects: AepExtractedEffectInfo[];
  warnings: AeUnsupportedPropertyWarning[];
  totalKeyframes: number;
  snapshot: AePropertySnapshot;
  converted: AepConversionOutputs;
}
