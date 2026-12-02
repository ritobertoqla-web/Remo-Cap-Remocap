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
  | 'topaz-studio'
  | 'ai-upscale'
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

export type TopazModelId =
  | 'prob-4'
  | 'ahq-12'
  | 'amq-13'
  | 'alq-13'
  | 'iris-3'
  | 'nyx-3'
  | 'ghq-5'
  | 'rhea-1';

export type TopazInterpolationModel = 'none' | 'apo-8' | 'chr-2' | 'chf-3';

export type TopazResolutionPreset =
  | 'original'
  | '1080p'
  | '2k_qhd'
  | '4k_uhd'
  | '2x';

export type TopazCodec = 'h264' | 'h265';

export interface TopazSettingsConfig {
  presetName: string;
  model: TopazModelId;
  resolutionPreset: TopazResolutionPreset;
  revertCompression: number; // 0..100 (Fix Compression / Deblock)
  recoverDetail: number; // 0..100 (Improve Detail / Structure)
  sharpen: number; // 0..100 (Contrast Adaptive Sharpen)
  reduceNoise: number; // 0..100 (Temporal + Spatial Denoise)
  dehalo: number; // 0..100 (Ringing & Halo Suppression)
  antiAliasDeblur: number; // 0..100 (Focus / Edge Deconvolution)
  recoverOriginalDetail: number; // 0..100 (Blend original texture back)
  targetFps: 0 | 30 | 60; // 0 = keep original fps
  interpolationModel: TopazInterpolationModel;
  stabilizeEnabled: boolean;
  stabilizeStrength: number; // 0..100
  grainEnabled: boolean;
  grainAmount: number; // 0..10
  grainSize: number; // 1..5
  codec: TopazCodec;
  crf: number; // 12..24
  faceRecoveryEnabled: boolean; // Neural RetinaFace + GPEN face detail redrawing
  faceRecoveryStrength: number; // 0..100
}

export interface TopazImportedFileInfo {
  fileName: string;
  sourceFormat:
    | 'topaz_json_preset'
    | 'topaz_cli_command'
    | 'topaz_kv_ini'
    | 'topaz_flat_json';
  importedName: string;
  detectedModelRaw?: string;
  appliedFields: string[];
  notes: string[];
}

export interface TopazRenderReport {
  modelLabel: string;
  appliedFilterChain: string;
  usedTwoPassStabilization: boolean;
  usedOriginalDetailBlend: boolean;
  usedNeuralFaceRecovery: boolean;
  facesRestoredCount: number;
  interpolationApplied: string;
  importedPresetName?: string;
}

export type AiJobType = 'upscale' | 'topaz_studio';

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
  inputVideo: AiMediaMeta;
  inputAudio?: AiMediaMeta;
  outputVideo?: AiMediaMeta;
  upscaleAnalysis?: AiUpscaleAnalysis;
  topazSettings?: TopazSettingsConfig;
  topazReport?: TopazRenderReport;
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
