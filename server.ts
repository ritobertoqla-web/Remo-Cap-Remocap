import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import type {
  AiEditAspect,
  AiEditStyle,
  AiStudioJobPublic,
  AiUpscaleTarget,
  BookingStatus,
  ChatMessage,
  ChatThread,
  EnhancementJob,
  IntakeMode,
  PublicChatMessage,
  PublicTrackingResponse,
  UserProfilePublic,
  VideoBooking,
} from './src/types/studio';
import {
  MIN_WAIT_MS,
  calculateUsageScore,
  clampSharpenPercent,
  detectQualityLabel,
  evaluateIntakeWindow,
  evaluateTrackingVisibility,
  filterItemsForOwner,
  generatePersonCode,
  isAllowedAudioFile,
  isAllowedImageFile,
  isAllowedVideoFile,
  isSafeAvatarDataUrl,
  rankUsersForLeaderboard,
  resolveSenderProfileForItem,
  sanitizePersonCode,
  validateChatText,
  validateChunkOffset,
  verifyUploadCompleteness,
} from './src/utils/studioRules';
import {
  probeMediaFile,
  runAiFootballEditPipeline,
  runAiUpscalePipeline,
} from './server/aiMediaEngine';
import { parseAePropertySnapshot } from './src/utils/aeSnapshotEngine';

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, '.studio-data');
const ORIGINAL_DIR = path.resolve(DATA_DIR, 'uploads', 'original');
const ENHANCED_DIR = path.resolve(DATA_DIR, 'uploads', 'enhanced');
const AI_INPUT_DIR = path.resolve(DATA_DIR, 'ai-studio', 'inputs');
const AI_OUTPUT_DIR = path.resolve(DATA_DIR, 'ai-studio', 'outputs');
const AVATARS_DIR = path.resolve(DATA_DIR, 'avatars');
const JOBS_FILE = path.resolve(DATA_DIR, 'jobs.json');
const AI_JOBS_FILE = path.resolve(DATA_DIR, 'ai-jobs.json');
const CHATS_FILE = path.resolve(DATA_DIR, 'chats.json');
const PUBLIC_CHAT_FILE = path.resolve(DATA_DIR, 'public-chat.json');
const BOOKINGS_FILE = path.resolve(DATA_DIR, 'bookings.json');
const USERS_FILE = path.resolve(DATA_DIR, 'users.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');
const SESSIONS_FILE = path.resolve(DATA_DIR, 'upload-sessions.json');

const SESSION_SECRET_FILE = path.resolve(DATA_DIR, '.session-secret');

function loadOrCreateSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(SESSION_SECRET_FILE)) {
      const existing = fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_SECRET_FILE, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const TOKEN_SECRET = loadOrCreateSessionSecret();
const FALLBACK_SALT = 'naqa-studio-vault-v1';
const FALLBACK_SCRYPT_HEX =
  '52032d9fe15a818857e7561cc9e47a142cde8d9b0d6e3668d5c4620d057b059e';

interface StudioSettings {
  intakeMode: IntakeMode;
  studioUtcOffsetMinutes: number;
}

interface StoredUser {
  id: string;
  username: string;
  displayName: string;
  country: string;
  passwordSalt: string;
  passwordHash: string;
  avatarFileName: string | null;
  avatarDataUrl?: string | null;
  isVip: boolean;
  videosSubmitted: number;
  bookingsCount: number;
  messagesCount: number;
  createdAt: number;
}

interface UploadSession {
  id: string;
  kind: 'original' | 'enhanced' | 'ai_video' | 'ai_audio';
  jobId: string;
  userId?: string;
  storedName: string;
  targetPath: string;
  fileName: string;
  mimeType: string;
  expectedSize: number;
  receivedBytes: number;
  width?: number;
  height?: number;
  durationSec?: number;
  personCode?: string;
  senderUsername?: string;
  senderName?: string;
  country?: string;
  clientNotes?: string;
  sharpenEnabled?: boolean;
  sharpenPercent?: number;
  adminNotes?: string;
  createdAt: number;
}

const activeSessions = new Map<string, UploadSession>();
const failedLoginAttempts = new Map<string, { count: number; resetAt: number }>();
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function loadUploadSessions(): void {
  const stored = readJsonArray<UploadSession>(SESSIONS_FILE);
  const cutoff = Date.now() - SESSION_MAX_AGE_MS;
  activeSessions.clear();
  for (const s of stored) {
    if (s && s.id && s.createdAt >= cutoff) {
      activeSessions.set(s.id, s);
    }
  }
}

function saveUploadSessions(): void {
  writeJsonAtomic(SESSIONS_FILE, Array.from(activeSessions.values()));
}

function ensureDirectories(): void {
  fs.mkdirSync(ORIGINAL_DIR, { recursive: true });
  fs.mkdirSync(ENHANCED_DIR, { recursive: true });
  fs.mkdirSync(AI_INPUT_DIR, { recursive: true });
  fs.mkdirSync(AI_OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
}

interface StoredAiJob extends AiStudioJobPublic {
  userId?: string;
  inputVideoStoredName: string;
  inputVideoFromPublic?: boolean;
  inputAudioStoredName?: string;
  outputVideoStoredName?: string;
  previewVideoStoredName?: string;
}

function loadAiJobs(): StoredAiJob[] {
  return readJsonArray<StoredAiJob>(AI_JOBS_FILE);
}

function saveAiJobs(jobs: StoredAiJob[]): void {
  writeJsonAtomic(AI_JOBS_FILE, jobs);
}

function toPublicAiJob(job: StoredAiJob, includeToken?: string): AiStudioJobPublic {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progressPct: job.progressPct,
    stageLabel: job.stageLabel,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    error: job.error,
    upscaleTarget: job.upscaleTarget,
    editStyle: job.editStyle,
    editAspect: job.editAspect,
    inputVideo: job.inputVideo,
    inputAudio: job.inputAudio,
    outputVideo: job.outputVideo,
    upscaleAnalysis: job.upscaleAnalysis,
    footballPlan: job.footballPlan,
    jobToken: includeToken,
  };
}

function signAiJobToken(jobId: string): string {
  return signToken({ role: 'ai_job', jobId }, 12 * 60 * 60 * 1000);
}

function extractAuthorizedAiJob(req: Request, job: StoredAiJob): boolean {
  const bearerUser = extractUserIdFromReq(req);
  if (bearerUser && job.userId && bearerUser === job.userId) {
    return true;
  }
  const headerToken = typeof req.headers['x-ai-job-token'] === 'string'
    ? req.headers['x-ai-job-token']
    : '';
  const queryToken = typeof req.query.jobToken === 'string' ? req.query.jobToken : '';
  const candidate = headerToken || queryToken;
  if (!candidate) return false;
  const parsed = verifySignedToken(candidate);
  return Boolean(parsed && parsed.role === 'ai_job' && parsed.jobId === job.id);
}

function confinePath(baseDir: string, fileName: string): string {
  const safeName = path.basename(fileName);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid file path');
  }
  return resolvedTarget;
}

function readJsonArray<T>(filePath: string): T[] {
  ensureDirectories();
  if (!fs.existsSync(filePath)) {
    writeJsonAtomic(filePath, []);
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDirectories();
  const tmpFile = `${filePath}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

function loadSettings(): StudioSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      const mode: IntakeMode =
        raw.intakeMode === 'open' ||
        raw.intakeMode === 'closed' ||
        raw.intakeMode === 'auto'
          ? raw.intakeMode
          : 'open';
      const offset = Number.isFinite(raw.studioUtcOffsetMinutes)
        ? Number(raw.studioUtcOffsetMinutes)
        : -new Date().getTimezoneOffset();
      return { intakeMode: mode, studioUtcOffsetMinutes: offset };
    }
  } catch {
    // Fallback
  }
  const initial: StudioSettings = {
    intakeMode: 'open',
    studioUtcOffsetMinutes: -new Date().getTimezoneOffset(),
  };
  writeJsonAtomic(SETTINGS_FILE, initial);
  return initial;
}

function getStudioNowDate(offsetMinutes: number): Date {
  const now = new Date();
  const localOffset = -now.getTimezoneOffset();
  const diffMs = (offsetMinutes - localOffset) * 60 * 1000;
  return new Date(now.getTime() + diffMs);
}

function loadJobs(): EnhancementJob[] {
  return readJsonArray<EnhancementJob>(JOBS_FILE);
}

function saveJobs(jobs: EnhancementJob[]): void {
  writeJsonAtomic(JOBS_FILE, jobs);
}

function loadChats(): ChatThread[] {
  return readJsonArray<ChatThread>(CHATS_FILE);
}

function saveChats(chats: ChatThread[]): void {
  writeJsonAtomic(CHATS_FILE, chats);
}

function loadPublicChat(): PublicChatMessage[] {
  return readJsonArray<PublicChatMessage>(PUBLIC_CHAT_FILE);
}

function savePublicChat(messages: PublicChatMessage[]): void {
  writeJsonAtomic(PUBLIC_CHAT_FILE, messages.slice(-250));
}

function loadBookings(): VideoBooking[] {
  return readJsonArray<VideoBooking>(BOOKINGS_FILE);
}

function saveBookings(bookings: VideoBooking[]): void {
  writeJsonAtomic(BOOKINGS_FILE, bookings);
}

function loadUsers(): StoredUser[] {
  return readJsonArray<StoredUser>(USERS_FILE);
}

function saveUsers(users: StoredUser[]): void {
  writeJsonAtomic(USERS_FILE, users);
}

function toPublicUser(user: StoredUser): UserProfilePublic {
  let avatarUrl: string | null = null;
  if (user.avatarFileName) {
    const safeFile = path.basename(user.avatarFileName);
    const diskPath = path.join(AVATARS_DIR, safeFile);
    if (fs.existsSync(diskPath)) {
      avatarUrl = `/api/avatars/${encodeURIComponent(safeFile)}`;
    } else if (isSafeAvatarDataUrl(user.avatarDataUrl)) {
      try {
        const match = user.avatarDataUrl.match(/^data:image\/[^;]+;base64,(.+)$/i);
        if (match) {
          fs.mkdirSync(AVATARS_DIR, { recursive: true });
          fs.writeFileSync(diskPath, Buffer.from(match[1], 'base64'));
          avatarUrl = `/api/avatars/${encodeURIComponent(safeFile)}`;
        }
      } catch {
        avatarUrl = user.avatarDataUrl;
      }
    }
  }
  if (!avatarUrl && isSafeAvatarDataUrl(user.avatarDataUrl)) {
    avatarUrl = user.avatarDataUrl;
  }

  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    country: user.country,
    avatarUrl,
    isVip: Boolean(user.isVip),
    videosSubmitted: user.videosSubmitted || 0,
    bookingsCount: user.bookingsCount || 0,
    messagesCount: user.messagesCount || 0,
    usageScore: calculateUsageScore({
      videosSubmitted: user.videosSubmitted || 0,
      bookingsCount: user.bookingsCount || 0,
      messagesCount: user.messagesCount || 0,
    }),
    createdAt: user.createdAt,
  };
}

function incrementUserMetric(
  userId: string | undefined,
  field: 'videosSubmitted' | 'bookingsCount' | 'messagesCount',
): void {
  if (!userId) return;
  const users = loadUsers();
  const user = users.find((u) => u.id === userId);
  if (!user) return;
  user[field] = (user[field] || 0) + 1;
  saveUsers(users);
}

function verifyAdminPasscode(input: string): boolean {
  const configured = process.env.ADMIN_PASSCODE?.trim();
  if (configured) {
    const a = Buffer.from(input, 'utf8');
    const b = Buffer.from(configured, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  const derived = crypto.scryptSync(input, FALLBACK_SALT, 32);
  const expected = Buffer.from(FALLBACK_SCRYPT_HEX, 'hex');
  return crypto.timingSafeEqual(derived, expected);
}

function signToken(
  payloadObj: Record<string, unknown>,
  ttlMs = 7 * 24 * 60 * 60 * 1000,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      ...payloadObj,
      exp: Date.now() + ttlMs,
      nonce: crypto.randomBytes(12).toString('hex'),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedToken(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    );
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function verifyAdminToken(token: string): boolean {
  const parsed = verifySignedToken(token);
  return Boolean(parsed && parsed.role === 'specialist');
}

function verifyAdminDownloadToken(token: string, jobId: string): boolean {
  const parsed = verifySignedToken(token);
  return Boolean(
    parsed &&
      parsed.role === 'admin_download' &&
      parsed.jobId === jobId,
  );
}

function verifyMemberMediaToken(token: string, jobId: string): string | null {
  const parsed = verifySignedToken(token);
  if (
    parsed &&
    parsed.role === 'member_media' &&
    parsed.jobId === jobId &&
    typeof parsed.userId === 'string'
  ) {
    return parsed.userId;
  }
  return null;
}

function extractUserIdFromReq(req: Request): string | undefined {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return undefined;
  const parsed = verifySignedToken(match[1]);
  if (!parsed || parsed.role !== 'member' || typeof parsed.userId !== 'string') {
    return undefined;
  }
  return parsed.userId;
}

function extractAuthorizedMemberForJob(req: Request, jobId: string): string | null {
  const bearerUserId = extractUserIdFromReq(req);
  if (bearerUserId) return bearerUserId;
  const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
  if (queryToken) {
    return verifyMemberMediaToken(queryToken, jobId);
  }
  return null;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match || !verifyAdminToken(match[1])) {
    res.status(401).json({ error: 'Unauthorized. Please enter the admin passcode.' });
    return;
  }
  next();
}

function requireUser(req: Request, res: Response, next: NextFunction): void {
  const userId = extractUserIdFromReq(req);
  if (!userId) {
    res.status(401).json({ error: 'Please sign in to your account first.' });
    return;
  }
  (req as Request & { userId?: string }).userId = userId;
  next();
}

function buildPublicTrackingPayload(
  job: EnhancementJob,
  nowMs: number,
  mediaToken?: string,
): PublicTrackingResponse {
  const evaluation = evaluateTrackingVisibility(
    {
      submittedAt: job.submittedAt,
      status: job.status,
      hasEnhancedFile: Boolean(job.enhancedFile),
    },
    nowMs,
    { immediateWhenCompleted: true },
  );

  const payload: PublicTrackingResponse = {
    id: job.id,
    personCode: job.personCode,
    senderName: job.senderName,
    senderUsername: job.senderUsername,
    country: job.country,
    clientNotes: job.clientNotes,
    sharpenEnabled: Boolean(job.sharpenEnabled),
    sharpenPercent: Number(job.sharpenPercent || 0),
    status: job.status,
    submittedAt: job.submittedAt,
    unlockAt: evaluation.unlockAtMs,
    serverNow: nowMs,
    stage: evaluation.stage,
    canRevealResult: evaluation.canRevealResult,
    remainingWaitMs: evaluation.remainingWaitMs,
    mediaToken,
    originalFile: {
      fileName: job.originalFile.fileName,
      sizeBytes: job.originalFile.sizeBytes,
      width: job.originalFile.width,
      height: job.originalFile.height,
      durationSec: job.originalFile.durationSec,
      qualityLabel: job.originalFile.qualityLabel,
    },
  };

  if (evaluation.canRevealResult && job.enhancedFile) {
    payload.enhancedFile = {
      fileName: job.enhancedFile.fileName,
      sizeBytes: job.enhancedFile.sizeBytes,
      width: job.enhancedFile.width,
      height: job.enhancedFile.height,
      durationSec: job.enhancedFile.durationSec,
      qualityLabel: job.enhancedFile.qualityLabel,
      completedAt: job.completedAt,
      adminNotes: job.adminNotes,
    };
  }

  return payload;
}

async function startServer() {
  ensureDirectories();
  loadJobs();
  loadChats();
  loadPublicChat();
  loadBookings();
  loadUsers();
  loadSettings();
  loadUploadSessions();

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Studio status
  app.get('/api/studio/status', (_req, res) => {
    const settings = loadSettings();
    const studioNow = getStudioNowDate(settings.studioUtcOffsetMinutes);
    const intake = evaluateIntakeWindow(studioNow, settings.intakeMode);
    res.json({
      serverTimeMs: Date.now(),
      studioTimeIso: studioNow.toISOString(),
      studioClockFormatted: studioNow.toTimeString().slice(0, 8),
      studioUtcOffsetMinutes: settings.studioUtcOffsetMinutes,
      intake,
    });
  });

  // Standalone PC Desktop App Launcher Downloads (Windows / macOS / Linux)
  app.get('/api/app-launcher/:platform', (req, res) => {
    const platform = String(req.params.platform || '').toLowerCase();
    const rawProto = req.headers['x-forwarded-proto'] === 'https' || req.secure ? 'https' : 'http';
    const rawHost = String(req.get('host') || 'localhost:3000').split(',')[0].trim();
    const envOrigin = process.env.APP_URL?.trim();
    const candidateOrigin =
      envOrigin && /^https?:\/\//i.test(envOrigin)
        ? envOrigin
        : `${rawProto}://${rawHost}`;

    let safeOrigin = '';
    try {
      const parsed = new URL(candidateOrigin);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        /^[a-zA-Z0-9.:-]+$/.test(parsed.host)
      ) {
        safeOrigin = `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      safeOrigin = '';
    }

    if (!safeOrigin) {
      res.status(400).json({ error: 'Invalid application origin.' });
      return;
    }

    if (platform === 'android') {
      const apkPath = path.resolve(ROOT_DIR, 'public', 'downloads', 'topazedent-hup.apk');
      if (!fs.existsSync(apkPath)) {
        res.status(404).json({ error: 'Android APK package is not available yet.' });
        return;
      }
      const stat = fs.statSync(apkPath);
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="topazedent-hup.apk"');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache');
      fs.createReadStream(apkPath).pipe(res);
      return;
    }

    if (platform === 'windows') {
      const bat = [
        '@echo off',
        'title topazedent.hup Desktop App',
        `set APP_URL=${safeOrigin}`,
        'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (',
        '  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%APP_URL%" --window-size=1360,860',
        '  exit /b',
        ')',
        'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (',
        '  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%APP_URL%" --window-size=1360,860',
        '  exit /b',
        ')',
        'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (',
        '  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --app="%APP_URL%" --window-size=1360,860',
        '  exit /b',
        ')',
        'start "" "%APP_URL%"',
      ].join('\r\n');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="topazedent-hup-windows-app.bat"');
      res.send(bat);
      return;
    }

    if (platform === 'mac') {
      const cmd = [
        '#!/usr/bin/env bash',
        `APP_URL="${safeOrigin}"`,
        'if [ -d "/Applications/Google Chrome.app" ]; then',
        '  open -na "Google Chrome" --args --app="$APP_URL"',
        'elif [ -d "/Applications/Microsoft Edge.app" ]; then',
        '  open -na "Microsoft Edge" --args --app="$APP_URL"',
        'else',
        '  open "$APP_URL"',
        'fi',
      ].join('\n');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="topazedent-hup-mac-app.command"');
      res.send(cmd);
      return;
    }

    if (platform === 'linux') {
      const desktop = [
        '[Desktop Entry]',
        'Version=1.0',
        'Type=Application',
        'Name=topazedent.hup',
        'Comment=Manual 8K Video Enhancement Studio',
        `Exec=google-chrome --app=${safeOrigin}`,
        'Terminal=false',
        'Categories=AudioVideo;Video;',
      ].join('\n');
      res.setHeader('Content-Type', 'application/x-desktop; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="topazedent-hup.desktop"');
      res.send(desktop);
      return;
    }

    res.status(404).json({ error: 'Unsupported platform.' });
  });

  // Public Community: VIP members + Usage Leaderboard (real users only)
  app.get('/api/community', (_req, res) => {
    const publicUsers = loadUsers().map(toPublicUser);
    const vips = publicUsers.filter((u) => u.isVip);
    const leaderboard = rankUsersForLeaderboard(publicUsers).slice(0, 25);
    res.json({ vips, leaderboard });
  });

  // Safe avatar file serving
  app.get('/api/avatars/:fileName', (req, res) => {
    try {
      const target = confinePath(AVATARS_DIR, req.params.fileName);
      if (!fs.existsSync(target)) {
        res.status(404).end();
        return;
      }
      res.sendFile(target);
    } catch {
      res.status(400).end();
    }
  });

  // User Auth: Register
  app.post('/api/auth/register', (req, res) => {
    const body = req.body ?? {};
    const username = String(body.username || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    const displayName = String(body.displayName || '').trim().slice(0, 60);
    const country = String(body.country || 'Worldwide').trim().slice(0, 60);
    const password = String(body.password || '');

    if (username.length < 3 || username.length > 24) {
      res.status(400).json({
        error: 'Username must be 3 to 24 characters (letters, numbers, ., _, -).',
      });
      return;
    }
    if (!displayName) {
      res.status(400).json({ error: 'Please enter your display name.' });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({
        error: 'Password must be at least 4 characters.',
      });
      return;
    }

    const users = loadUsers();
    if (users.some((u) => u.username === username)) {
      res.status(409).json({ error: 'This username is already taken.' });
      return;
    }

    const userId = `usr-${crypto.randomUUID()}`;
    let avatarFileName: string | null = null;
    let safeAvatarDataUrl: string | null = null;
    if (isSafeAvatarDataUrl(body.avatarDataUrl)) {
      safeAvatarDataUrl = body.avatarDataUrl;
      const match = body.avatarDataUrl.match(/^data:image\/([a-z0-9+.-]+);base64,(.+)$/i);
      if (match) {
        const ext = match[1].toLowerCase().includes('png')
          ? '.png'
          : match[1].toLowerCase().includes('webp')
            ? '.webp'
            : match[1].toLowerCase().includes('gif')
              ? '.gif'
              : '.jpg';
        avatarFileName = `${userId}-${Date.now()}${ext}`;
        try {
          fs.mkdirSync(AVATARS_DIR, { recursive: true });
          fs.writeFileSync(
            confinePath(AVATARS_DIR, avatarFileName),
            Buffer.from(match[2], 'base64'),
          );
        } catch {
          avatarFileName = null;
        }
      }
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 32).toString('hex');
    const newUser: StoredUser = {
      id: userId,
      username,
      displayName,
      country: country || 'Worldwide',
      passwordSalt: salt,
      passwordHash: hash,
      avatarFileName,
      avatarDataUrl: safeAvatarDataUrl,
      isVip: false,
      videosSubmitted: 0,
      bookingsCount: 0,
      messagesCount: 0,
      createdAt: Date.now(),
    };

    users.push(newUser);
    saveUsers(users);

    const token = signToken({ role: 'member', userId: newUser.id });
    res.json({ user: toPublicUser(newUser), token });
  });

  // User Auth: Login
  app.post('/api/auth/login', (req, res) => {
    const body = req.body ?? {};
    const username = String(body.username || '')
      .trim()
      .toLowerCase();
    const password = String(body.password || '');
    const users = loadUsers();
    const user = users.find((u) => u.username === username);
    if (!user || !password) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const derived = crypto.scryptSync(password, user.passwordSalt, 32);
    const expected = Buffer.from(user.passwordHash, 'hex');
    if (derived.length !== expected.length || !crypto.timingSafeEqual(derived, expected)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const token = signToken({ role: 'member', userId: user.id });
    res.json({ user: toPublicUser(user), token });
  });

  // User Auth: Me
  app.get('/api/auth/me', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId;
    const users = loadUsers();
    const user = users.find((u) => u.id === userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    res.json({ user: toPublicUser(user) });
  });

  // User Auth: Upload / Update Profile Avatar
  app.post(
    '/api/auth/avatar',
    requireUser,
    express.raw({ type: 'image/*', limit: '3mb' }),
    (req, res) => {
      const userId = (req as Request & { userId?: string }).userId!;
      const rawName = String(req.headers['x-file-name'] || 'avatar.png');
      const mimeType = String(req.headers['content-type'] || 'image/png');
      const buf = req.body as Buffer;

      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        res.status(400).json({ error: 'Empty image file.' });
        return;
      }
      if (!isAllowedImageFile(rawName, mimeType)) {
        res.status(400).json({
          error: 'Only JPG, PNG, WebP, or GIF profile photos are allowed.',
        });
        return;
      }

      const users = loadUsers();
      const user = users.find((u) => u.id === userId);
      if (!user) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      const ext =
        path.extname(rawName).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.png';
      const avatarFileName = `${user.id}-${Date.now()}${ext}`;
      const targetPath = confinePath(AVATARS_DIR, avatarFileName);

      if (user.avatarFileName) {
        try {
          const oldPath = confinePath(AVATARS_DIR, user.avatarFileName);
          if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
        } catch {
          // Ignore old cleanup failure
        }
      }

      fs.writeFileSync(targetPath, buf);
      user.avatarFileName = avatarFileName;
      if (buf.length <= 550_000) {
        const cleanMime = mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
        user.avatarDataUrl = `data:${cleanMime};base64,${buf.toString('base64')}`;
      }
      saveUsers(users);

      res.json({ user: toPublicUser(user) });
    },
  );

  // Client upload: init (accepts real video submissions 24/7 unless explicitly paused by admin)
  app.post('/api/uploads/init', requireUser, (req, res) => {
    const settings = loadSettings();
    const studioNow = getStudioNowDate(settings.studioUtcOffsetMinutes);
    const intake = evaluateIntakeWindow(studioNow, settings.intakeMode);

    if (settings.intakeMode === 'closed') {
      res.status(403).json({
        error:
          'Submissions are temporarily paused by the studio owner. You can reserve a slot 24/7 in the Reservations section.',
        intake,
      });
      return;
    }

    const userId = (req as Request & { userId?: string }).userId!;
    const user = loadUsers().find((u) => u.id === userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found. Please sign in again.' });
      return;
    }

    const body = req.body ?? {};
    const fileName = String(body.fileName || '').trim();
    const mimeType = String(body.mimeType || 'video/mp4').trim();
    const expectedSize = Number(body.fileSize);
    const senderName = user.displayName;
    const senderUsername = user.username;
    const country = user.country || 'Worldwide';
    const clientNotes = String(body.clientNotes || '').trim().slice(0, 500);
    const sharpenEnabled = Boolean(body.sharpenEnabled);
    const sharpenPercent = clampSharpenPercent(sharpenEnabled, body.sharpenPercent);
    const width = Number.isFinite(Number(body.width))
      ? Number(body.width)
      : undefined;
    const height = Number.isFinite(Number(body.height))
      ? Number(body.height)
      : undefined;
    const durationSec = Number.isFinite(Number(body.durationSec))
      ? Number(body.durationSec)
      : undefined;

    if (!fileName || !isAllowedVideoFile(fileName, mimeType)) {
      res.status(400).json({
        error: 'Please select a valid video file (supports all formats up to 8K RAW).',
      });
      return;
    }

    if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
      res.status(400).json({ error: 'Invalid file size.' });
      return;
    }

    const jobs = loadJobs();
    let personCode = generatePersonCode();
    while (jobs.some((j) => j.personCode.toUpperCase() === personCode)) {
      personCode = generatePersonCode();
    }

    const ext = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '') || '.mp4';
    const jobId = `job-${crypto.randomUUID()}`;
    const sessionId = `up-${crypto.randomUUID()}`;
    const storedName = `${jobId}-original${ext}`;
    const targetPath = confinePath(ORIGINAL_DIR, storedName);

    fs.writeFileSync(targetPath, Buffer.alloc(0));

    activeSessions.set(sessionId, {
      id: sessionId,
      kind: 'original',
      jobId,
      userId: user.id,
      storedName,
      targetPath,
      fileName: path.basename(fileName),
      mimeType,
      expectedSize,
      receivedBytes: 0,
      width,
      height,
      durationSec,
      personCode,
      senderUsername,
      senderName,
      country,
      clientNotes,
      sharpenEnabled,
      sharpenPercent,
      createdAt: Date.now(),
    });
    saveUploadSessions();

    res.json({ sessionId, jobId, personCode });
  });

  // Chunk binary receiver (idempotent random-offset writing for lossless 8K retries)
  app.put(
    '/api/uploads/:sessionId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req, res) => {
      const session = activeSessions.get(req.params.sessionId);
      if (!session) {
        res.status(404).json({ error: 'Upload session not found or expired.' });
        return;
      }

      if (session.kind === 'enhanced') {
        const auth = req.headers.authorization || '';
        const match = auth.match(/^Bearer\s+(.+)$/i);
        if (!match || !verifyAdminToken(match[1])) {
          res.status(401).json({ error: 'Unauthorized.' });
          return;
        }
      } else if (session.userId) {
        const reqUserId = extractUserIdFromReq(req);
        if (reqUserId !== session.userId) {
          res.status(401).json({ error: 'Unauthorized upload session.' });
          return;
        }
      }

      const chunk = req.body as Buffer;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
        res.status(400).json({ error: 'Empty chunk payload.' });
        return;
      }

      const rawOffsetHeader = req.headers['x-chunk-offset'];
      const offset =
        typeof rawOffsetHeader === 'string' && rawOffsetHeader.trim() !== ''
          ? Number(rawOffsetHeader)
          : session.receivedBytes;

      const offsetCheck = validateChunkOffset(
        offset,
        chunk.length,
        session.expectedSize,
      );
      if (!offsetCheck.ok) {
        res.status(400).json({ error: offsetCheck.error || 'Invalid video chunk.' });
        return;
      }

      if (!fs.existsSync(session.targetPath)) {
        fs.writeFileSync(session.targetPath, Buffer.alloc(0));
      }

      const fd = fs.openSync(session.targetPath, 'r+');
      try {
        let writtenTotal = 0;
        while (writtenTotal < chunk.length) {
          const written = fs.writeSync(
            fd,
            chunk,
            writtenTotal,
            chunk.length - writtenTotal,
            offset + writtenTotal,
          );
          if (written <= 0) {
            throw new Error('Failed to write video bytes to storage.');
          }
          writtenTotal += written;
        }
      } finally {
        fs.closeSync(fd);
      }

      session.receivedBytes = Math.max(
        session.receivedBytes,
        offset + chunk.length,
      );
      saveUploadSessions();
      res.json({
        receivedBytes: session.receivedBytes,
        writtenBytes: chunk.length,
        chunkOffset: offset,
      });
    },
  );

  // Client upload: complete
  app.post('/api/uploads/:sessionId/complete', requireUser, (req, res) => {
    const reqUserId = (req as Request & { userId?: string }).userId!;
    const session = activeSessions.get(req.params.sessionId);
    if (!session || session.kind !== 'original' || session.userId !== reqUserId) {
      res.status(404).json({ error: 'Invalid upload session.' });
      return;
    }

    if (!fs.existsSync(session.targetPath)) {
      res.status(400).json({ error: 'Uploaded video file is missing on server.' });
      return;
    }

    const stat = fs.statSync(session.targetPath);
    const completeCheck = verifyUploadCompleteness(
      session.expectedSize,
      stat.size,
    );
    if (!completeCheck.ok) {
      res.status(400).json({ error: completeCheck.error });
      return;
    }

    const submittedAt = Date.now();
    const newJob: EnhancementJob = {
      id: session.jobId,
      personCode: session.personCode!,
      userId: session.userId,
      senderUsername: session.senderUsername,
      senderName: session.senderName || 'Member',
      country: session.country || 'Worldwide',
      clientNotes: session.clientNotes || '',
      sharpenEnabled: Boolean(session.sharpenEnabled),
      sharpenPercent: Number(session.sharpenPercent || 0),
      status: 'pending',
      submittedAt,
      unlockAt: submittedAt + MIN_WAIT_MS,
      originalFile: {
        fileName: session.fileName,
        storedName: session.storedName,
        mimeType: session.mimeType,
        sizeBytes: stat.size,
        width: session.width,
        height: session.height,
        durationSec: session.durationSec,
        qualityLabel: detectQualityLabel(session.width, session.height),
        uploadedAt: submittedAt,
      },
    };

    const jobs = loadJobs();
    jobs.unshift(newJob);
    saveJobs(jobs);
    incrementUserMetric(session.userId, 'videosSubmitted');
    activeSessions.delete(session.id);
    saveUploadSessions();

    res.json({
      jobId: newJob.id,
      personCode: newJob.personCode,
      submittedAt: newJob.submittedAt,
      unlockAt: newJob.unlockAt,
      qualityLabel: newJob.originalFile.qualityLabel,
      sizeBytes: newJob.originalFile.sizeBytes,
      sharpenEnabled: newJob.sharpenEnabled,
      sharpenPercent: newJob.sharpenPercent,
    });
  });

  // Account-only: list signed-in user's submitted videos and delivered masters
  app.get('/api/my/jobs', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const nowMs = Date.now();
    const myJobs = filterItemsForOwner(loadJobs(), userId)
      .sort((a, b) => b.submittedAt - a.submittedAt)
      .map((job) => {
        const mediaToken = signToken(
          { role: 'member_media', userId, jobId: job.id },
          2 * 60 * 60 * 1000,
        );
        return buildPublicTrackingPayload(job, nowMs, mediaToken);
      });
    res.json({ jobs: myJobs, serverNow: nowMs });
  });

  // Account-only: download full-quality lossless enhanced master delivered to owner's account
  app.get('/api/my/jobs/:id/download', (req, res) => {
    const jobId = String(req.params.id || '').trim();
    const authUserId = extractAuthorizedMemberForJob(req, jobId);
    if (!authUserId) {
      res.status(401).json({ error: 'Please sign in to download your video.' });
      return;
    }

    const job = loadJobs().find((j) => j.id === jobId && j.userId === authUserId);
    if (!job) {
      res.status(404).json({ error: 'Video order not found in your account.' });
      return;
    }

    const evaluation = evaluateTrackingVisibility(
      {
        submittedAt: job.submittedAt,
        status: job.status,
        hasEnhancedFile: Boolean(job.enhancedFile),
      },
      Date.now(),
      { immediateWhenCompleted: true },
    );

    if (!evaluation.canRevealResult || !job.enhancedFile) {
      res.status(403).json({
        error:
          'Your video is still being enhanced by the studio. It will unlock automatically as soon as it finishes.',
        remainingWaitMs: evaluation.remainingWaitMs,
      });
      return;
    }

    const filePath = confinePath(ENHANCED_DIR, job.enhancedFile.storedName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Enhanced video file was not found on the server.' });
      return;
    }

    res.download(filePath, job.enhancedFile.fileName, {
      headers: {
        'Content-Type':
          job.enhancedFile.mimeType || 'application/octet-stream',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Account-only: Range-capable stream for owner's 8K Before/After comparison
  app.get('/api/my/jobs/:id/stream/:kind', (req, res) => {
    const jobId = String(req.params.id || '').trim();
    const kind = String(req.params.kind || '').toLowerCase();
    const authUserId = extractAuthorizedMemberForJob(req, jobId);
    if (!authUserId) {
      res.status(401).json({ error: 'Please sign in to preview your video.' });
      return;
    }
    if (kind !== 'original' && kind !== 'enhanced') {
      res.status(400).json({ error: 'Invalid stream request.' });
      return;
    }

    const job = loadJobs().find((j) => j.id === jobId && j.userId === authUserId);
    if (!job) {
      res.status(404).json({ error: 'Video order not found in your account.' });
      return;
    }

    const evaluation = evaluateTrackingVisibility(
      {
        submittedAt: job.submittedAt,
        status: job.status,
        hasEnhancedFile: Boolean(job.enhancedFile),
      },
      Date.now(),
      { immediateWhenCompleted: true },
    );

    if (!evaluation.canRevealResult || !job.enhancedFile) {
      res.status(403).json({
        error:
          'Result preview will be available as soon as the enhanced video is uploaded.',
        remainingWaitMs: evaluation.remainingWaitMs,
      });
      return;
    }

    const targetMeta = kind === 'original' ? job.originalFile : job.enhancedFile;
    const baseDir = kind === 'original' ? ORIGINAL_DIR : ENHANCED_DIR;
    const filePath = confinePath(baseDir, targetMeta.storedName);

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Video stream file not found.' });
      return;
    }

    const mime =
      targetMeta.mimeType && targetMeta.mimeType.startsWith('video/')
        ? targetMeta.mimeType
        : 'video/mp4';

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(filePath, {
      headers: {
        'Content-Type': mime,
      },
    });
  });

  // Account-only 24/7 Video Reservations / Bookings
  app.get('/api/my/bookings', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const myBookings = filterItemsForOwner(loadBookings(), userId).sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    res.json({ bookings: myBookings });
  });

  app.post('/api/bookings', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const user = loadUsers().find((u) => u.id === userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found. Please sign in again.' });
      return;
    }

    const body = req.body ?? {};
    const videoTitle = String(body.videoTitle || '').trim().slice(0, 120);
    const resolutionNote = String(body.resolutionNote || '8K / 4K').trim().slice(0, 40);
    const sharpenPercent = clampSharpenPercent(true, body.sharpenPercent ?? 65);
    const notes = String(body.notes || '').trim().slice(0, 500);

    if (!videoTitle) {
      res.status(400).json({ error: 'Please describe the video you want to reserve.' });
      return;
    }

    const bookings = loadBookings();
    let bookingCode = `BK-${Math.floor(1000 + Math.random() * 9000)}`;
    while (bookings.some((b) => b.bookingCode === bookingCode)) {
      bookingCode = `BK-${Math.floor(1000 + Math.random() * 9000)}`;
    }

    const now = Date.now();
    const booking: VideoBooking = {
      id: `bk-${crypto.randomUUID()}`,
      bookingCode,
      userId: user.id,
      name: user.displayName,
      country: user.country || 'Worldwide',
      contactInfo: `@${user.username}`,
      videoTitle,
      resolutionNote,
      sharpenPercent,
      notes,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    };

    bookings.unshift(booking);
    saveBookings(bookings);
    incrementUserMetric(user.id, 'bookingsCount');

    res.json({ booking });
  });

  app.get('/api/bookings/track/:code', (req, res) => {
    const clean = sanitizePersonCode(req.params.code || '');
    if (!clean) {
      res.status(400).json({ error: 'Invalid booking code.' });
      return;
    }
    const bookings = loadBookings();
    const booking = bookings.find((b) => b.bookingCode.toUpperCase() === clean);
    if (!booking) {
      res.status(404).json({ error: 'No reservation found for this code.' });
      return;
    }
    res.json({ booking });
  });

  // Public tracking lookup
  app.get('/api/jobs/track/:code', (req, res) => {
    const cleanedCode = sanitizePersonCode(req.params.code || '');
    if (!cleanedCode) {
      res.status(400).json({ error: 'Please enter a valid tracking code.' });
      return;
    }
    const jobs = loadJobs();
    const job = jobs.find(
      (item) => item.personCode.toUpperCase() === cleanedCode,
    );
    if (!job) {
      res.status(404).json({ error: 'No request found for that tracking code.' });
      return;
    }

    res.json(buildPublicTrackingPayload(job, Date.now()));
  });

  // Public full-quality enhanced download
  app.get('/api/jobs/track/:code/download', (req, res) => {
    const cleanedCode = sanitizePersonCode(req.params.code || '');
    if (!cleanedCode) {
      res.status(400).json({ error: 'Invalid code.' });
      return;
    }
    const jobs = loadJobs();
    const job = jobs.find(
      (item) => item.personCode.toUpperCase() === cleanedCode,
    );
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    const evaluation = evaluateTrackingVisibility(
      {
        submittedAt: job.submittedAt,
        status: job.status,
        hasEnhancedFile: Boolean(job.enhancedFile),
      },
      Date.now(),
      { immediateWhenCompleted: true },
    );

    if (!evaluation.canRevealResult || !job.enhancedFile) {
      res.status(403).json({
        error:
          'Result is still processing. It unlocks immediately once enhancement completes.',
        remainingWaitMs: evaluation.remainingWaitMs,
      });
      return;
    }

    const filePath = confinePath(ENHANCED_DIR, job.enhancedFile.storedName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Enhanced video file was not found on the server.' });
      return;
    }

    res.download(filePath, job.enhancedFile.fileName, {
      headers: {
        'Content-Type':
          job.enhancedFile.mimeType || 'application/octet-stream',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Public unlocked Range-capable Before/After comparison streams
  app.get('/api/jobs/track/:code/stream/:kind', (req, res) => {
    const cleanedCode = sanitizePersonCode(req.params.code || '');
    const kind = String(req.params.kind || '').toLowerCase();
    if (!cleanedCode || (kind !== 'original' && kind !== 'enhanced')) {
      res.status(400).json({ error: 'Invalid stream request.' });
      return;
    }

    const jobs = loadJobs();
    const job = jobs.find(
      (item) => item.personCode.toUpperCase() === cleanedCode,
    );
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    const evaluation = evaluateTrackingVisibility(
      {
        submittedAt: job.submittedAt,
        status: job.status,
        hasEnhancedFile: Boolean(job.enhancedFile),
      },
      Date.now(),
      { immediateWhenCompleted: true },
    );

    if (!evaluation.canRevealResult || !job.enhancedFile) {
      res.status(403).json({
        error:
          'Result preview is waiting for the enhanced video to finish uploading.',
        remainingWaitMs: evaluation.remainingWaitMs,
      });
      return;
    }

    const targetMeta = kind === 'original' ? job.originalFile : job.enhancedFile;
    const baseDir = kind === 'original' ? ORIGINAL_DIR : ENHANCED_DIR;
    const filePath = confinePath(baseDir, targetMeta.storedName);

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Video stream file not found.' });
      return;
    }

    const mime =
      targetMeta.mimeType && targetMeta.mimeType.startsWith('video/')
        ? targetMeta.mimeType
        : 'video/mp4';

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(filePath, {
      headers: {
        'Content-Type': mime,
      },
    });
  });

  // Account-linked live chat with owner (24/7)
  app.get('/api/my/chat', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const chats = loadChats();
    const thread = chats.find((c) => c.userId === userId) || null;
    res.json({ thread });
  });

  app.get('/api/chat/:threadId', (req, res) => {
    const threadId = String(req.params.threadId || '').trim();
    if (!threadId) {
      res.status(400).json({ error: 'Invalid chat thread ID.' });
      return;
    }
    const chats = loadChats();
    const thread = chats.find((c) => c.id === threadId);
    if (!thread) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ thread });
  });

  app.post('/api/chat/send', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const user = loadUsers().find((u) => u.id === userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found. Please sign in again.' });
      return;
    }

    const body = req.body ?? {};
    const text = validateChatText(body.text);
    if (!text) {
      res.status(400).json({ error: 'Please write a message first.' });
      return;
    }

    const chats = loadChats();
    const now = Date.now();
    let thread = chats.find((c) => c.userId === user.id);

    if (!thread) {
      thread = {
        id: `chat-${crypto.randomUUID()}`,
        userId: user.id,
        clientName: user.displayName,
        country: user.country || 'Worldwide',
        createdAt: now,
        updatedAt: now,
        unreadByOwner: 0,
        messages: [],
      };
      chats.unshift(thread);
    } else {
      thread.clientName = user.displayName;
      thread.country = user.country || thread.country || 'Worldwide';
    }

    const msg: ChatMessage = {
      id: `msg-${crypto.randomUUID()}`,
      sender: 'client',
      text,
      createdAt: now,
    };

    thread.messages.push(msg);
    thread.updatedAt = now;
    thread.unreadByOwner += 1;
    saveChats(chats);
    incrementUserMetric(user.id, 'messagesCount');

    res.json({ thread });
  });

  // Admin authentication
  app.post('/api/admin/login', (req, res) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const rate = failedLoginAttempts.get(ip);
    if (rate && rate.resetAt > now && rate.count >= 8) {
      res.status(429).json({
        error: 'Too many incorrect attempts. Please wait one minute.',
      });
      return;
    }

    const passcode = String(req.body?.passcode || '').trim();
    if (!passcode || !verifyAdminPasscode(passcode)) {
      const nextCount = rate && rate.resetAt > now ? rate.count + 1 : 1;
      failedLoginAttempts.set(ip, {
        count: nextCount,
        resetAt: now + 60 * 1000,
      });
      res.status(401).json({ error: 'Incorrect admin passcode.' });
      return;
    }

    failedLoginAttempts.delete(ip);
    const token = signToken({ role: 'specialist' });
    res.json({ token });
  });

  // Admin: list real jobs, chats, bookings, and registered users with sender identity
  app.get('/api/admin/jobs', requireAdmin, (_req, res) => {
    const publicUsers = loadUsers().map(toPublicUser);
    const usersById = new Map(publicUsers.map((u) => [u.id, u]));

    const jobs = loadJobs().map((job) => ({
      ...job,
      senderProfile: resolveSenderProfileForItem(job.userId, usersById),
    }));
    const chats = loadChats()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((thread) => ({
        ...thread,
        senderProfile: resolveSenderProfileForItem(thread.userId, usersById),
      }));
    const bookings = loadBookings()
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((booking) => ({
        ...booking,
        senderProfile: resolveSenderProfileForItem(booking.userId, usersById),
      }));
    const users = rankUsersForLeaderboard(publicUsers);
    const settings = loadSettings();
    const studioNow = getStudioNowDate(settings.studioUtcOffsetMinutes);
    const intake = evaluateIntakeWindow(studioNow, settings.intakeMode);
    res.json({
      jobs,
      chats,
      bookings,
      users,
      settings,
      intake,
      serverNow: Date.now(),
    });
  });

  // Admin: toggle VIP badge for a user
  app.patch('/api/admin/users/:userId/vip', requireAdmin, (req, res) => {
    const users = loadUsers();
    const user = users.find((u) => u.id === req.params.userId);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    user.isVip = Boolean(req.body?.isVip);
    saveUsers(users);
    res.json({ user: toPublicUser(user) });
  });

  app.delete('/api/admin/users/:userId', requireAdmin, (req, res) => {
    const users = loadUsers();
    const idx = users.findIndex((u) => u.id === req.params.userId);
    if (idx === -1) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const [removed] = users.splice(idx, 1);
    saveUsers(users);
    if (removed.avatarFileName) {
      try {
        const p = confinePath(AVATARS_DIR, removed.avatarFileName);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore
      }
    }
    res.json({ deleted: true });
  });

  // Admin: confirm/reply/delete 24/7 bookings
  app.patch('/api/admin/bookings/:id', requireAdmin, (req, res) => {
    const bookings = loadBookings();
    const booking = bookings.find((b) => b.id === req.params.id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    const nextStatus = req.body?.status;
    if (
      nextStatus === 'queued' ||
      nextStatus === 'confirmed' ||
      nextStatus === 'completed'
    ) {
      booking.status = nextStatus as BookingStatus;
    }
    if (typeof req.body?.adminReply === 'string') {
      booking.adminReply = req.body.adminReply.trim().slice(0, 500);
    }
    booking.updatedAt = Date.now();
    saveBookings(bookings);
    res.json({ booking });
  });

  app.delete('/api/admin/bookings/:id', requireAdmin, (req, res) => {
    const bookings = loadBookings();
    const idx = bookings.findIndex((b) => b.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    bookings.splice(idx, 1);
    saveBookings(bookings);
    res.json({ deleted: true });
  });

  // Admin: update intake window mode
  app.patch('/api/admin/settings', requireAdmin, (req, res) => {
    const current = loadSettings();
    const mode = req.body?.intakeMode;
    const offset = req.body?.studioUtcOffsetMinutes;

    const updated: StudioSettings = {
      intakeMode:
        mode === 'auto' || mode === 'open' || mode === 'closed'
          ? mode
          : current.intakeMode,
      studioUtcOffsetMinutes: Number.isFinite(Number(offset))
        ? Number(offset)
        : current.studioUtcOffsetMinutes,
    };

    writeJsonAtomic(SETTINGS_FILE, updated);
    const studioNow = getStudioNowDate(updated.studioUtcOffsetMinutes);
    res.json({
      settings: updated,
      intake: evaluateIntakeWindow(studioNow, updated.intakeMode),
    });
  });

  // Admin: issue short-lived single-file download token so multi-GB 8K videos stream natively
  app.post('/api/admin/jobs/:id/download-token', requireAdmin, (req, res) => {
    const jobs = loadJobs();
    const job = jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }
    const dlToken = signToken(
      { role: 'admin_download', jobId: job.id },
      5 * 60 * 1000,
    );
    res.json({ dlToken });
  });

  // Admin: download original raw video at full lossless quality
  app.get('/api/admin/jobs/:id/original', (req, res) => {
    const auth = req.headers.authorization || '';
    const bearerMatch = auth.match(/^Bearer\s+(.+)$/i);
    const dlToken =
      typeof req.query.dlToken === 'string' ? req.query.dlToken : '';

    const authorized =
      (bearerMatch && verifyAdminToken(bearerMatch[1])) ||
      (dlToken && verifyAdminDownloadToken(dlToken, req.params.id));

    if (!authorized) {
      res
        .status(401)
        .json({ error: 'Unauthorized. Please enter the admin passcode.' });
      return;
    }

    const jobs = loadJobs();
    const job = jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }
    const filePath = confinePath(ORIGINAL_DIR, job.originalFile.storedName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Original file not found on disk.' });
      return;
    }

    res.download(filePath, job.originalFile.fileName, {
      headers: {
        'Content-Type':
          job.originalFile.mimeType || 'application/octet-stream',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Admin: upload enhanced full-quality video (init)
  app.post('/api/admin/jobs/:id/enhanced/init', requireAdmin, (req, res) => {
    const jobs = loadJobs();
    const job = jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    const body = req.body ?? {};
    const fileName = String(body.fileName || '').trim();
    const mimeType = String(body.mimeType || 'video/mp4').trim();
    const expectedSize = Number(body.fileSize);
    const width = Number.isFinite(Number(body.width))
      ? Number(body.width)
      : undefined;
    const height = Number.isFinite(Number(body.height))
      ? Number(body.height)
      : undefined;
    const durationSec = Number.isFinite(Number(body.durationSec))
      ? Number(body.durationSec)
      : undefined;
    const adminNotes = String(body.adminNotes || '').trim().slice(0, 500);

    if (!fileName || !isAllowedVideoFile(fileName, mimeType)) {
      res.status(400).json({ error: 'Please choose a valid enhanced video file.' });
      return;
    }

    if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
      res.status(400).json({ error: 'Invalid enhanced video file size.' });
      return;
    }

    const ext = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '') || '.mp4';
    const sessionId = `enh-${crypto.randomUUID()}`;
    const storedName = `${job.id}-enhanced-${Date.now()}${ext}`;
    const targetPath = confinePath(ENHANCED_DIR, storedName);
    fs.writeFileSync(targetPath, Buffer.alloc(0));

    activeSessions.set(sessionId, {
      id: sessionId,
      kind: 'enhanced',
      jobId: job.id,
      storedName,
      targetPath,
      fileName: path.basename(fileName),
      mimeType,
      expectedSize,
      receivedBytes: 0,
      width,
      height,
      durationSec,
      adminNotes,
      createdAt: Date.now(),
    });
    saveUploadSessions();

    res.json({ sessionId });
  });

  // Admin: complete enhanced video upload
  app.post('/api/admin/jobs/:id/enhanced/complete', requireAdmin, (req, res) => {
    const sessionId = String(req.body?.sessionId || '');
    const session = activeSessions.get(sessionId);
    if (!session || session.kind !== 'enhanced' || session.jobId !== req.params.id) {
      res.status(404).json({ error: 'Invalid enhanced upload session.' });
      return;
    }

    const jobs = loadJobs();
    const job = jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    if (!fs.existsSync(session.targetPath)) {
      res.status(400).json({ error: 'Enhanced video file is missing on server.' });
      return;
    }

    const stat = fs.statSync(session.targetPath);
    const completeCheck = verifyUploadCompleteness(
      session.expectedSize,
      stat.size,
    );
    if (!completeCheck.ok) {
      res.status(400).json({ error: completeCheck.error });
      return;
    }

    const now = Date.now();

    if (job.enhancedFile) {
      try {
        const oldPath = confinePath(ENHANCED_DIR, job.enhancedFile.storedName);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // Ignore cleanup failure
      }
    }

    job.status = 'completed';
    job.completedAt = now;
    job.adminNotes = session.adminNotes || job.adminNotes || '';
    job.enhancedFile = {
      fileName: session.fileName,
      storedName: session.storedName,
      mimeType: session.mimeType,
      sizeBytes: stat.size,
      width: session.width,
      height: session.height,
      durationSec: session.durationSec,
      qualityLabel: detectQualityLabel(session.width, session.height),
      uploadedAt: now,
    };

    saveJobs(jobs);
    activeSessions.delete(session.id);
    saveUploadSessions();
    res.json({ job });
  });

  // Admin: Auto-master a user's real submitted video with the FFmpeg studio sharpen/upscale engine & deliver immediately
  app.post('/api/admin/jobs/:id/auto-enhance', requireAdmin, async (req, res) => {
    const jobs = loadJobs();
    const job = jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }
    const origPath = confinePath(ORIGINAL_DIR, job.originalFile.storedName);
    if (!fs.existsSync(origPath)) {
      res.status(404).json({ error: 'Original video file is missing on server.' });
      return;
    }

    const rawTarget = String(req.body?.target || 'native_master');
    const target: AiUpscaleTarget =
      rawTarget === 'native_master' ||
      rawTarget === '2k_qhd' ||
      rawTarget === '4k_uhd' ||
      rawTarget === '60fps_smooth'
        ? rawTarget
        : 'native_master';
    const adminNotes = String(req.body?.adminNotes || '').trim().slice(0, 500);

    try {
      job.status = 'processing';
      saveJobs(jobs);

      const inputMeta = await probeMediaFile(
        origPath,
        job.originalFile.fileName,
        job.originalFile.mimeType || 'video/mp4',
      );

      const outStoredName = `${job.id}-enhanced-${Date.now()}.mp4`;
      const outPath = confinePath(ENHANCED_DIR, outStoredName);
      const previewTmpPath = confinePath(AI_OUTPUT_DIR, `${job.id}-adm-preview.mp4`);

      const result = await runAiUpscalePipeline({
        inputVideoPath: origPath,
        outputVideoPath: outPath,
        previewVideoPath: previewTmpPath,
        inputMeta,
        target,
        sharpenPercent: job.sharpenEnabled ? job.sharpenPercent : 55,
        onStage: () => {},
      });

      try {
        if (fs.existsSync(previewTmpPath)) fs.unlinkSync(previewTmpPath);
      } catch {
        // Ignore temp preview cleanup
      }

      const freshJobs = loadJobs();
      const targetJob = freshJobs.find((j) => j.id === job.id);
      if (!targetJob) {
        res.status(404).json({ error: 'Job removed during processing.' });
        return;
      }

      if (targetJob.enhancedFile) {
        try {
          const prevPath = confinePath(ENHANCED_DIR, targetJob.enhancedFile.storedName);
          if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath);
        } catch {
          // Ignore old cleanup
        }
      }

      const now = Date.now();
      targetJob.status = 'completed';
      targetJob.completedAt = now;
      targetJob.adminNotes =
        adminNotes || targetJob.adminNotes || `Studio FFmpeg Master (${targetJob.sharpenEnabled ? `${targetJob.sharpenPercent}% sharpen` : 'Clean Pass'})`;
      targetJob.enhancedFile = {
        fileName: `enhanced_${path.parse(targetJob.originalFile.fileName).name}.mp4`,
        storedName: outStoredName,
        mimeType: 'video/mp4',
        sizeBytes: result.outputMeta.sizeBytes,
        width: result.outputMeta.width,
        height: result.outputMeta.height,
        durationSec: result.outputMeta.durationSec,
        qualityLabel: result.outputMeta.qualityLabel,
        uploadedAt: now,
      };
      saveJobs(freshJobs);
      res.json({ job: targetJob });
    } catch (err) {
      const freshJobs = loadJobs();
      const revert = freshJobs.find((j) => j.id === job.id);
      if (revert && !revert.enhancedFile) {
        revert.status = 'pending';
        saveJobs(freshJobs);
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Auto-enhance failed.',
      });
    }
  });

  // Admin: delete job
  app.delete('/api/admin/jobs/:id', requireAdmin, (req, res) => {
    const jobs = loadJobs();
    const idx = jobs.findIndex((j) => j.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }
    const [removed] = jobs.splice(idx, 1);
    saveJobs(jobs);

    try {
      const origPath = confinePath(ORIGINAL_DIR, removed.originalFile.storedName);
      if (fs.existsSync(origPath)) fs.unlinkSync(origPath);
      if (removed.enhancedFile) {
        const enhPath = confinePath(ENHANCED_DIR, removed.enhancedFile.storedName);
        if (fs.existsSync(enhPath)) fs.unlinkSync(enhPath);
      }
    } catch {
      // Ignore cleanup errors
    }

    res.json({ deleted: true });
  });

  // Admin: reply to chat thread
  app.post('/api/admin/chats/:threadId/reply', requireAdmin, (req, res) => {
    const text = validateChatText(req.body?.text);
    if (!text) {
      res.status(400).json({ error: 'Please write a reply message.' });
      return;
    }

    const chats = loadChats();
    const thread = chats.find((c) => c.id === req.params.threadId);
    if (!thread) {
      res.status(404).json({ error: 'Chat thread not found.' });
      return;
    }

    const now = Date.now();
    thread.messages.push({
      id: `msg-${crypto.randomUUID()}`,
      sender: 'owner',
      text,
      createdAt: now,
    });
    thread.updatedAt = now;
    thread.unreadByOwner = 0;
    saveChats(chats);

    res.json({ thread });
  });

  app.post('/api/admin/chats/:threadId/read', requireAdmin, (req, res) => {
    const chats = loadChats();
    const thread = chats.find((c) => c.id === req.params.threadId);
    if (!thread) {
      res.status(404).json({ error: 'Chat thread not found.' });
      return;
    }
    thread.unreadByOwner = 0;
    saveChats(chats);
    res.json({ thread });
  });

  app.delete('/api/admin/chats/:threadId', requireAdmin, (req, res) => {
    const chats = loadChats();
    const idx = chats.findIndex((c) => c.id === req.params.threadId);
    if (idx === -1) {
      res.status(404).json({ error: 'Chat thread not found.' });
      return;
    }
    chats.splice(idx, 1);
    saveChats(chats);
    res.json({ deleted: true });
  });

  // =========================================================================
  // AI Auto Quality Upscaler & AI Football Edit Studio Routes (24/7)
  // =========================================================================

  app.post('/api/ai/upload/init', (req, res) => {
    const body = req.body ?? {};
    const mediaKind = body.mediaKind === 'audio' ? 'audio' : 'video';
    const fileName = String(body.fileName || '').trim();
    const mimeType = String(
      body.mimeType || (mediaKind === 'audio' ? 'audio/mpeg' : 'video/mp4'),
    ).trim();
    const expectedSize = Number(body.fileSize);

    if (mediaKind === 'video') {
      if (!fileName || !isAllowedVideoFile(fileName, mimeType)) {
        res.status(400).json({
          error: 'Please select a valid video file (MP4, MOV, MKV, WebM, etc.).',
        });
        return;
      }
    } else if (!fileName || !isAllowedAudioFile(fileName, mimeType)) {
      res.status(400).json({
        error: 'Please select a valid audio song file (MP3, WAV, M4A, AAC, OGG, FLAC).',
      });
      return;
    }

    if (!Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > 2_000_000_000) {
      res.status(400).json({ error: 'Invalid media file size.' });
      return;
    }

    const userId = extractUserIdFromReq(req);
    const defaultExt = mediaKind === 'audio' ? '.mp3' : '.mp4';
    const ext = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '') || defaultExt;
    const sessionId = `aiup-${crypto.randomUUID()}`;
    const storedName = `${sessionId}${ext}`;
    const targetPath = confinePath(AI_INPUT_DIR, storedName);
    fs.writeFileSync(targetPath, Buffer.alloc(0));

    activeSessions.set(sessionId, {
      id: sessionId,
      kind: mediaKind === 'audio' ? 'ai_audio' : 'ai_video',
      jobId: sessionId,
      userId,
      storedName,
      targetPath,
      fileName: path.basename(fileName),
      mimeType,
      expectedSize,
      receivedBytes: 0,
      createdAt: Date.now(),
    });
    saveUploadSessions();

    res.json({
      sessionId,
      uploadToken: signToken({ role: 'ai_upload', sessionId }, 6 * 60 * 60 * 1000),
    });
  });

  app.put(
    '/api/ai/upload/:sessionId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req, res) => {
      const session = activeSessions.get(req.params.sessionId);
      if (
        !session ||
        (session.kind !== 'ai_video' && session.kind !== 'ai_audio')
      ) {
        res.status(404).json({ error: 'AI upload session not found or expired.' });
        return;
      }

      const chunk = req.body as Buffer;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
        res.status(400).json({ error: 'Empty chunk payload.' });
        return;
      }

      const rawOffsetHeader = req.headers['x-chunk-offset'];
      const offset =
        typeof rawOffsetHeader === 'string' && rawOffsetHeader.trim() !== ''
          ? Number(rawOffsetHeader)
          : session.receivedBytes;

      const offsetCheck = validateChunkOffset(
        offset,
        chunk.length,
        session.expectedSize,
      );
      if (!offsetCheck.ok) {
        res.status(400).json({ error: offsetCheck.error || 'Invalid chunk.' });
        return;
      }

      if (!fs.existsSync(session.targetPath)) {
        fs.writeFileSync(session.targetPath, Buffer.alloc(0));
      }

      const fd = fs.openSync(session.targetPath, 'r+');
      try {
        let writtenTotal = 0;
        while (writtenTotal < chunk.length) {
          const written = fs.writeSync(
            fd,
            chunk,
            writtenTotal,
            chunk.length - writtenTotal,
            offset + writtenTotal,
          );
          if (written <= 0) {
            throw new Error('Failed to write AI media chunk.');
          }
          writtenTotal += written;
        }
      } finally {
        fs.closeSync(fd);
      }

      session.receivedBytes = Math.max(
        session.receivedBytes,
        offset + chunk.length,
      );
      saveUploadSessions();
      res.json({
        receivedBytes: session.receivedBytes,
        writtenBytes: chunk.length,
        chunkOffset: offset,
      });
    },
  );

  app.post('/api/ai/upscale/start', async (req, res) => {
    try {
      const body = req.body ?? {};
      const userId = extractUserIdFromReq(req);
      const rawTarget = String(body.target || '2k_qhd');
      const target: AiUpscaleTarget =
        rawTarget === 'native_master' ||
        rawTarget === '2k_qhd' ||
        rawTarget === '4k_uhd' ||
        rawTarget === '60fps_smooth'
          ? rawTarget
          : '2k_qhd';
      const userSharpenPercent = Number.isFinite(Number(body.sharpenPercent))
        ? Math.max(0, Math.min(100, Math.round(Number(body.sharpenPercent))))
        : undefined;

      let inputVideoPath = '';
      let storedName = '';
      let fileName = '';
      let mimeType = 'video/mp4';
      let fromPublic = false;

      if (body.useSampleClip === true) {
        const sampleRel = 'YouCut_20261128_202950133_84585821.mp4';
        const samplePath = confinePath(
          path.resolve(ROOT_DIR, 'public', 'assets', 'aistudio'),
          sampleRel,
        );
        if (!fs.existsSync(samplePath)) {
          res.status(404).json({ error: 'Sample video clip is unavailable.' });
          return;
        }
        inputVideoPath = samplePath;
        storedName = sampleRel;
        fileName = 'Studio_Sample_Footage.mp4';
        fromPublic = true;
      } else {
        const sessionId = String(body.videoSessionId || '').trim();
        const session = activeSessions.get(sessionId);
        if (!session || session.kind !== 'ai_video') {
          res.status(400).json({ error: 'Video upload session not found.' });
          return;
        }
        if (!fs.existsSync(session.targetPath)) {
          res.status(400).json({ error: 'Uploaded video file is missing.' });
          return;
        }
        const stat = fs.statSync(session.targetPath);
        const completeCheck = verifyUploadCompleteness(session.expectedSize, stat.size);
        if (!completeCheck.ok) {
          res.status(400).json({ error: completeCheck.error });
          return;
        }
        inputVideoPath = session.targetPath;
        storedName = session.storedName;
        fileName = session.fileName;
        mimeType = session.mimeType;
        activeSessions.delete(sessionId);
        saveUploadSessions();
      }

      const inputMeta = await probeMediaFile(inputVideoPath, fileName, mimeType);
      const jobId = `aij-${crypto.randomUUID()}`;
      const outputStoredName = `${jobId}-upscaled.mp4`;
      const previewStoredName = `${jobId}-preview.mp4`;
      const outputVideoPath = confinePath(AI_OUTPUT_DIR, outputStoredName);
      const previewVideoPath = confinePath(AI_OUTPUT_DIR, previewStoredName);

      const storedJob: StoredAiJob = {
        id: jobId,
        type: 'upscale',
        userId,
        status: 'analyzing_ai',
        progressPct: 8,
        stageLabel: 'Preparing video for Gemini AI quality inspection...',
        createdAt: Date.now(),
        upscaleTarget: target,
        inputVideo: {
          fileName: inputMeta.fileName,
          mimeType: inputMeta.mimeType,
          sizeBytes: inputMeta.sizeBytes,
          width: inputMeta.width,
          height: inputMeta.height,
          fps: inputMeta.fps,
          durationSec: inputMeta.durationSec,
          bitRate: inputMeta.bitRate,
          qualityLabel: inputMeta.qualityLabel,
        },
        inputVideoStoredName: storedName,
        inputVideoFromPublic: fromPublic,
      };

      const aiJobs = loadAiJobs();
      aiJobs.unshift(storedJob);
      saveAiJobs(aiJobs.slice(0, 80));

      const jobToken = signAiJobToken(jobId);
      res.json({ job: toPublicAiJob(storedJob, jobToken) });

      void (async () => {
        try {
          const result = await runAiUpscalePipeline({
            inputVideoPath,
            outputVideoPath,
            previewVideoPath,
            inputMeta,
            target,
            sharpenPercent: userSharpenPercent,
            onStage: (status, pct, label) => {
              const list = loadAiJobs();
              const item = list.find((j) => j.id === jobId);
              if (item) {
                item.status = status;
                item.progressPct = pct;
                item.stageLabel = label;
                saveAiJobs(list);
              }
            },
          });

          const list = loadAiJobs();
          const item = list.find((j) => j.id === jobId);
          if (item) {
            item.status = 'completed';
            item.progressPct = 100;
            item.stageLabel = 'AI quality restoration complete.';
            item.completedAt = Date.now();
            item.upscaleAnalysis = result.analysis;
            item.outputVideo = result.outputMeta;
            item.outputVideoStoredName = outputStoredName;
            if (result.previewGenerated) {
              item.previewVideoStoredName = previewStoredName;
            }
            saveAiJobs(list);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'AI upscale failed.';
          const list = loadAiJobs();
          const item = list.find((j) => j.id === jobId);
          if (item) {
            item.status = 'failed';
            item.progressPct = 0;
            item.stageLabel = 'AI processing failed.';
            item.error = msg;
            saveAiJobs(list);
          }
        }
      })();
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Could not start AI upscale.',
      });
    }
  });

  app.post('/api/ai/football-edit/start', async (req, res) => {
    try {
      const body = req.body ?? {};
      const userId = extractUserIdFromReq(req);

      const rawStyle = String(body.style || 'viral_beat_montage');
      const style: AiEditStyle =
        rawStyle === 'viral_beat_montage' ||
        rawStyle === 'pro_warp_reverse' ||
        rawStyle === 'twixtor_velocity' ||
        rawStyle === 'aggressive_phonk' ||
        rawStyle === 'after_effects_sync'
          ? rawStyle
          : 'viral_beat_montage';

      const rawAspect = String(body.aspect || 'original');
      const aspect: AiEditAspect =
        rawAspect === '9:16' ||
        rawAspect === '16:9' ||
        rawAspect === '1:1' ||
        rawAspect === 'original'
          ? rawAspect
          : 'original';

      const detectedBpm = Number.isFinite(Number(body.detectedBpm))
        ? Math.max(60, Math.min(200, Math.round(Number(body.detectedBpm))))
        : undefined;
      const beatTimes: number[] = Array.isArray(body.beatTimes)
        ? body.beatTimes
            .map((t: unknown) => Number(t))
            .filter((t: number) => Number.isFinite(t) && t >= 0)
            .slice(0, 200)
        : [];
      const sharpenPercent = Number.isFinite(Number(body.sharpenPercent))
        ? Math.max(0, Math.min(100, Math.round(Number(body.sharpenPercent))))
        : 60;
      const denoiseStrength = Number.isFinite(Number(body.denoiseStrength))
        ? Math.max(0.5, Math.min(6, Number(body.denoiseStrength)))
        : 2.4;

      const strictAeMode = body.strictAeMode === true;
      const pureSnapshotOnly = body.pureSnapshotOnly === true;

      let aeSnapshotRaw: unknown;
      if (body.aeSnapshot !== undefined && body.aeSnapshot !== null) {
        try {
          parseAePropertySnapshot(body.aeSnapshot, undefined, { strict: strictAeMode });
          aeSnapshotRaw = body.aeSnapshot;
        } catch (err) {
          res.status(400).json({
            error:
              err instanceof Error
                ? err.message
                : 'Invalid ae-property-snapshot JSON payload.',
          });
          return;
        }
      }

      const enableTransitions = body.enableTransitions === true && !pureSnapshotOnly;
      const manualCutsRaw = Array.isArray(body.manualCuts) ? body.manualCuts.slice(0, 20) : [];
      const manualCuts: import('./src/types/studio').ManualClipCut[] = manualCutsRaw
        .filter((c: unknown): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c: Record<string, unknown>, idx: number) => {
          const startSec = Math.max(0, Number(c.startSec) || 0);
          const endSec = Math.max(startSec + 0.25, Number(c.endSec) || startSec + 1.0);
          return {
            id: String(c.id || `cut-${idx + 1}`).slice(0, 48),
            label: String(c.label || `Clip #${idx + 1}`).slice(0, 48),
            startSec: Number(startSec.toFixed(3)),
            endSec: Number(endSec.toFixed(3)),
            speedMultiplier: Math.max(0.25, Math.min(3, Number(c.speedMultiplier) || 1)),
            reverseDirection: (
              ['forward', 'reverse', 'boomerang'].includes(String(c.reverseDirection))
                ? String(c.reverseDirection)
                : 'forward'
            ) as import('./src/types/studio').AiReverseDirection,
            applyAeFile: c.applyAeFile !== false,
          };
        });

      const suggestedCutsRaw = Array.isArray(body.suggestedCutPoints)
        ? body.suggestedCutPoints.slice(0, 14)
        : [];
      const suggestedCuts = suggestedCutsRaw
        .filter((c: unknown): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c: Record<string, unknown>, idx: number) => ({
          id: String(c.id || `cut-${idx + 1}`).slice(0, 48),
          index: Math.max(1, Math.round(Number(c.index) || idx + 1)),
          beatTimeSec: Math.max(0, Number(c.beatTimeSec) || 0),
          videoStartSec: Math.max(0, Number(c.videoStartSec) || 0),
          videoEndSec: Math.max(0.5, Number(c.videoEndSec) || 1.5),
          suggestedSpeed: Math.max(0.4, Math.min(2.5, Number(c.suggestedSpeed) || 1)),
          reverseDirection: (
            ['forward', 'reverse', 'boomerang'].includes(String(c.reverseDirection))
              ? String(c.reverseDirection)
              : 'forward'
          ) as import('./src/types/studio').AiReverseDirection,
          suggestedEffect: (
            [
              'warp_chroma',
              'zoom_whip_in',
              'zoom_whip_out',
              'deep_glow_hit',
              'shake_warp',
              'zoom_punch',
              'flash_impact',
              'camera_shake',
              'rgb_glitch',
              'whip_pan',
              'smooth_dissolve',
            ].includes(String(c.suggestedEffect))
              ? String(c.suggestedEffect)
              : 'warp_chroma'
          ) as import('./src/types/studio').AiFootballEffectType,
          intensity: (
            ['soft', 'build', 'hit', 'drop'].includes(String(c.intensity))
              ? String(c.intensity)
              : 'hit'
          ) as 'soft' | 'build' | 'hit' | 'drop',
          confidence: Math.max(0, Math.min(100, Math.round(Number(c.confidence) || 80))),
          label: String(c.label || 'Beat cut').slice(0, 80),
          enabled: c.enabled !== false,
        }));

      let inputVideoPath = '';
      let storedVideoName = '';
      let videoFileName = '';
      let videoMime = 'video/mp4';
      let videoFromPublic = false;

      if (body.useSampleVideo === true) {
        const sampleRel = 'VID_20261128_150320_a4a0b44e.mp4';
        const samplePath = confinePath(
          path.resolve(ROOT_DIR, 'public', 'assets', 'aistudio'),
          sampleRel,
        );
        if (!fs.existsSync(samplePath)) {
          res.status(404).json({ error: 'Sample football video is unavailable.' });
          return;
        }
        inputVideoPath = samplePath;
        storedVideoName = sampleRel;
        videoFileName = 'Sample_Football_Clip.mp4';
        videoFromPublic = true;
      } else {
        const videoSessionId = String(body.videoSessionId || '').trim();
        const vSession = activeSessions.get(videoSessionId);
        if (!vSession || vSession.kind !== 'ai_video') {
          res.status(400).json({ error: 'Please upload your football video first.' });
          return;
        }
        if (!fs.existsSync(vSession.targetPath)) {
          res.status(400).json({ error: 'Uploaded football video file is missing.' });
          return;
        }
        const vStat = fs.statSync(vSession.targetPath);
        const vComplete = verifyUploadCompleteness(vSession.expectedSize, vStat.size);
        if (!vComplete.ok) {
          res.status(400).json({ error: vComplete.error });
          return;
        }
        inputVideoPath = vSession.targetPath;
        storedVideoName = vSession.storedName;
        videoFileName = vSession.fileName;
        videoMime = vSession.mimeType;
        activeSessions.delete(videoSessionId);
      }

      const audioSessionId = String(body.audioSessionId || '').trim();
      let inputAudioPath: string | undefined;
      let storedAudioName: string | undefined;
      let audioFileName: string | undefined;
      let audioMime = 'audio/mpeg';

      if (audioSessionId) {
        const aSession = activeSessions.get(audioSessionId);
        if (!aSession || aSession.kind !== 'ai_audio') {
          res.status(400).json({ error: 'Please upload your chosen song/audio file first.' });
          return;
        }
        if (!fs.existsSync(aSession.targetPath)) {
          res.status(400).json({ error: 'Uploaded song file is missing.' });
          return;
        }
        const aStat = fs.statSync(aSession.targetPath);
        const aComplete = verifyUploadCompleteness(aSession.expectedSize, aStat.size);
        if (!aComplete.ok) {
          res.status(400).json({ error: aComplete.error });
          return;
        }
        inputAudioPath = aSession.targetPath;
        storedAudioName = aSession.storedName;
        audioFileName = aSession.fileName;
        audioMime = aSession.mimeType;
        activeSessions.delete(audioSessionId);
      } else if (manualCuts.length === 0) {
        res.status(400).json({
          error: 'Please upload your song or add clip cuts in the Clip Cutter.',
        });
        return;
      }
      saveUploadSessions();

      const videoMeta = await probeMediaFile(inputVideoPath, videoFileName, videoMime);
      const audioMeta =
        inputAudioPath && audioFileName
          ? await probeMediaFile(inputAudioPath, audioFileName, audioMime)
          : undefined;

      const jobId = `aifb-${crypto.randomUUID()}`;
      const outputStoredName = `${jobId}-football-edit.mp4`;
      const outputVideoPath = confinePath(AI_OUTPUT_DIR, outputStoredName);

      const storedJob: StoredAiJob = {
        id: jobId,
        type: 'football_edit',
        userId,
        status: manualCuts.length > 0 ? 'rendering_ffmpeg' : 'analyzing_ai',
        progressPct: 8,
        stageLabel:
          manualCuts.length > 0
            ? 'Preparing direct Clip Cutter + AE render...'
            : 'Sending video & song to Gemini AI for scene & beat recognition...',
        createdAt: Date.now(),
        editStyle: style,
        editAspect: aspect,
        inputVideo: {
          fileName: videoMeta.fileName,
          mimeType: videoMeta.mimeType,
          sizeBytes: videoMeta.sizeBytes,
          width: videoMeta.width,
          height: videoMeta.height,
          fps: videoMeta.fps,
          durationSec: videoMeta.durationSec,
          bitRate: videoMeta.bitRate,
          qualityLabel: videoMeta.qualityLabel,
        },
        inputAudio: audioMeta
          ? {
              fileName: audioMeta.fileName,
              mimeType: audioMeta.mimeType,
              sizeBytes: audioMeta.sizeBytes,
              durationSec: audioMeta.durationSec,
              bitRate: audioMeta.bitRate,
              qualityLabel: 'Audio Track',
            }
          : undefined,
        inputVideoStoredName: storedVideoName,
        inputVideoFromPublic: videoFromPublic,
        inputAudioStoredName: storedAudioName,
      };

      const aiJobs = loadAiJobs();
      aiJobs.unshift(storedJob);
      saveAiJobs(aiJobs.slice(0, 80));

      const jobToken = signAiJobToken(jobId);
      res.json({ job: toPublicAiJob(storedJob, jobToken) });

      void (async () => {
        try {
          const result = await runAiFootballEditPipeline({
            inputVideoPath,
            inputAudioPath,
            outputVideoPath,
            videoMeta,
            audioMeta,
            style,
            aspect,
            aeSnapshotRaw,
            beatTimes,
            denoiseStrength,
            sharpenPercent,
            enableTransitions,
            pureSnapshotOnly,
            strictAeMode,
            manualCuts: manualCuts.length > 0 ? manualCuts : undefined,
            beatHints:
              suggestedCuts.length > 0 || detectedBpm
                ? { bpm: detectedBpm, suggestedCuts }
                : undefined,
            onStage: (status, pct, label) => {
              const list = loadAiJobs();
              const item = list.find((j) => j.id === jobId);
              if (item) {
                item.status = status;
                item.progressPct = pct;
                item.stageLabel = label;
                saveAiJobs(list);
              }
            },
          });

          const list = loadAiJobs();
          const item = list.find((j) => j.id === jobId);
          if (item) {
            item.status = 'completed';
            item.progressPct = 100;
            item.stageLabel = 'AI Football Edit ready!';
            item.completedAt = Date.now();
            item.footballPlan = result.plan;
            item.outputVideo = result.outputMeta;
            item.outputVideoStoredName = outputStoredName;
            saveAiJobs(list);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'AI football edit failed.';
          const list = loadAiJobs();
          const item = list.find((j) => j.id === jobId);
          if (item) {
            item.status = 'failed';
            item.progressPct = 0;
            item.stageLabel = 'AI football edit failed.';
            item.error = msg;
            saveAiJobs(list);
          }
        }
      })();
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Could not start AI football edit.',
      });
    }
  });

  app.get('/api/ai/jobs', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const myJobs = loadAiJobs()
      .filter((j) => j.userId === userId)
      .slice(0, 30)
      .map((j) => toPublicAiJob(j, signAiJobToken(j.id)));
    res.json({ jobs: myJobs });
  });

  app.post('/api/ai/jobs/batch', (req, res) => {
    const userId = extractUserIdFromReq(req);
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 30) : [];
    const tokenMap = new Map<string, string>();
    for (const raw of items) {
      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        const id = String(obj.id || '').trim();
        const tok = String(obj.jobToken || '').trim();
        if (id && tok) tokenMap.set(id, tok);
      }
    }

    const matched: AiStudioJobPublic[] = [];
    for (const job of loadAiJobs()) {
      const ownsByUser = Boolean(userId && job.userId && job.userId === userId);
      const savedTok = tokenMap.get(job.id);
      const parsedTok = savedTok ? verifySignedToken(savedTok) : null;
      const ownsByToken = Boolean(parsedTok && parsedTok.role === 'ai_job' && parsedTok.jobId === job.id);
      if (ownsByUser || ownsByToken) {
        matched.push(toPublicAiJob(job, signAiJobToken(job.id)));
      }
      if (matched.length >= 30) break;
    }

    res.json({ jobs: matched });
  });

  // =========================================================================
  // Public Global Community Chat Room (All App Users + Real WebSocket Sync)
  // =========================================================================

  function createPublicChatMessageRecord(
    user: StoredUser,
    text: string,
    replyToId?: string,
  ): PublicChatMessage {
    const pub = toPublicUser(user);
    const existing = loadPublicChat();
    let replyTo: PublicChatMessage['replyTo'];
    if (replyToId) {
      const target = existing.find((m) => m.id === replyToId);
      if (target) {
        replyTo = {
          id: target.id,
          displayName: target.displayName,
          text: target.text.slice(0, 120),
        };
      }
    }
    const msg: PublicChatMessage = {
      id: `pub-${crypto.randomUUID()}`,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      country: user.country || 'Worldwide',
      avatarUrl: pub.avatarUrl,
      isVip: Boolean(user.isVip),
      text,
      replyTo,
      createdAt: Date.now(),
    };
    existing.push(msg);
    savePublicChat(existing);
    incrementUserMetric(user.id, 'messagesCount');
    return msg;
  }

  let broadcastPublicChatMessage: (msg: PublicChatMessage) => void = () => {};
  let broadcastPublicChatDeleted: (id: string) => void = () => {};

  app.get('/api/public-chat/messages', (_req, res) => {
    const messages = loadPublicChat().slice(-150);
    res.json({ messages });
  });

  app.post('/api/public-chat/messages', requireUser, (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const user = loadUsers().find((u) => u.id === userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found. Please sign in again.' });
      return;
    }
    const text = validateChatText(req.body?.text);
    if (!text) {
      res.status(400).json({ error: 'Please write a message first.' });
      return;
    }
    const replyToId =
      typeof req.body?.replyToId === 'string' ? req.body.replyToId.trim() : undefined;
    const message = createPublicChatMessageRecord(user, text, replyToId);
    broadcastPublicChatMessage(message);
    res.json({ message });
  });

  app.delete('/api/public-chat/messages/:id', (req, res) => {
    const userId = extractUserIdFromReq(req);
    const auth = req.headers.authorization || '';
    const bearer = auth.match(/^Bearer\s+(.+)$/i);
    const isAdmin = Boolean(bearer && verifyAdminToken(bearer[1]));

    const list = loadPublicChat();
    const idx = list.findIndex((m) => m.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    if (!isAdmin && (!userId || list[idx].userId !== userId)) {
      res.status(403).json({ error: 'You can only delete your own messages.' });
      return;
    }
    const [removed] = list.splice(idx, 1);
    savePublicChat(list);
    broadcastPublicChatDeleted(removed.id);
    res.json({ deleted: true, id: removed.id });
  });

  app.get('/api/ai/jobs/:id', (req, res) => {
    const job = loadAiJobs().find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'AI job not found.' });
      return;
    }
    if (!extractAuthorizedAiJob(req, job)) {
      res.status(401).json({ error: 'Unauthorized access to AI job.' });
      return;
    }
    res.json({ job: toPublicAiJob(job, signAiJobToken(job.id)) });
  });

  app.get('/api/ai/jobs/:id/stream/:kind', (req, res) => {
    const job = loadAiJobs().find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'AI job not found.' });
      return;
    }
    if (!extractAuthorizedAiJob(req, job)) {
      res.status(401).json({ error: 'Unauthorized stream access.' });
      return;
    }

    const kind = String(req.params.kind || '').toLowerCase();
    let targetPath = '';
    let mime = 'video/mp4';

    if (kind === 'input') {
      targetPath = job.inputVideoFromPublic
        ? confinePath(path.resolve(ROOT_DIR, 'public', 'assets', 'aistudio'), job.inputVideoStoredName)
        : confinePath(AI_INPUT_DIR, job.inputVideoStoredName);
      mime = job.inputVideo.mimeType || 'video/mp4';
    } else if (kind === 'output') {
      if (!job.outputVideoStoredName || job.status !== 'completed') {
        res.status(409).json({ error: 'Output video is not finished yet.' });
        return;
      }
      const preferPreview = req.query.preview === '1' && job.previewVideoStoredName;
      const candidatePath = preferPreview
        ? confinePath(AI_OUTPUT_DIR, job.previewVideoStoredName!)
        : confinePath(AI_OUTPUT_DIR, job.outputVideoStoredName);
      targetPath =
        preferPreview && !fs.existsSync(candidatePath)
          ? confinePath(AI_OUTPUT_DIR, job.outputVideoStoredName)
          : candidatePath;
      mime = 'video/mp4';
    } else {
      res.status(400).json({ error: 'Invalid stream kind.' });
      return;
    }

    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Video file not found on disk.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(targetPath, {
      acceptRanges: true,
      cacheControl: false,
      headers: {
        'Content-Type': mime.startsWith('video/') ? mime : 'video/mp4',
      },
    });
  });

  app.get('/api/ai/jobs/:id/download', (req, res) => {
    const job = loadAiJobs().find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'AI job not found.' });
      return;
    }
    if (!extractAuthorizedAiJob(req, job)) {
      res.status(401).json({ error: 'Unauthorized download access.' });
      return;
    }
    if (!job.outputVideoStoredName || job.status !== 'completed') {
      res.status(409).json({ error: 'Output video is not finished yet.' });
      return;
    }

    const targetPath = confinePath(AI_OUTPUT_DIR, job.outputVideoStoredName);
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Enhanced file missing on disk.' });
      return;
    }

    const stat = fs.statSync(targetPath);
    res.setHeader('Content-Length', String(stat.size));
    res.download(targetPath, job.outputVideo?.fileName || 'topazedent-ai-output.mp4', {
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(stat.size),
        'Cache-Control': 'private, no-store, no-transform',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;

  // Real-time WebSocket server for Global Public Community Chat (/ws/community-chat)
  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Map<WebSocket, { userId?: string }>();

  const getPresenceSnapshot = () => {
    const users = loadUsers();
    const usersById = new Map(users.map((u) => [u.id, toPublicUser(u)]));
    const uniqueOnline = new Map<string, UserProfilePublic>();
    for (const meta of wsClients.values()) {
      if (meta.userId) {
        const pub = usersById.get(meta.userId);
        if (pub) uniqueOnline.set(pub.id, pub);
      }
    }
    return {
      onlineCount: Math.max(1, wsClients.size),
      onlineUsers: Array.from(uniqueOnline.values()),
    };
  };

  const broadcastWsJson = (payload: unknown) => {
    const encoded = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  };

  broadcastPublicChatMessage = (message: PublicChatMessage) => {
    broadcastWsJson({ type: 'chat:message', message });
  };

  broadcastPublicChatDeleted = (id: string) => {
    broadcastWsJson({ type: 'chat:deleted', id });
  };

  const broadcastPresence = () => {
    const presence = getPresenceSnapshot();
    broadcastWsJson({ type: 'chat:presence', ...presence });
  };

  wss.on('connection', (ws, req) => {
    let authenticatedUserId: string | undefined;
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const tokenParam = reqUrl.searchParams.get('token') || '';
      if (tokenParam) {
        const verified = verifySignedToken(tokenParam);
        if (verified && verified.role === 'member' && typeof verified.userId === 'string') {
          authenticatedUserId = verified.userId;
        }
      }
    } catch {
      // Guest viewer connection (read-only until authenticated)
    }

    wsClients.set(ws, { userId: authenticatedUserId });

    const presence = getPresenceSnapshot();
    ws.send(
      JSON.stringify({
        type: 'chat:init',
        messages: loadPublicChat().slice(-150),
        ...presence,
      }),
    );
    broadcastPresence();

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw || '{}')) as Record<string, unknown>;
        const msgType = String(data.type || '');
        if (msgType === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }

        if (msgType === 'chat:auth') {
          const tok = typeof data.token === 'string' ? data.token : '';
          const verified = tok ? verifySignedToken(tok) : null;
          const nextUid =
            verified && verified.role === 'member' && typeof verified.userId === 'string'
              ? verified.userId
              : undefined;
          wsClients.set(ws, { userId: nextUid });
          broadcastPresence();
          return;
        }

        if (msgType === 'chat:send') {
          const meta = wsClients.get(ws);
          const uid = meta?.userId;
          if (!uid) {
            ws.send(
              JSON.stringify({
                type: 'chat:error',
                error: 'Please sign in to your account to send messages.',
              }),
            );
            return;
          }
          const user = loadUsers().find((u) => u.id === uid);
          if (!user) {
            ws.send(JSON.stringify({ type: 'chat:error', error: 'Account not found.' }));
            return;
          }
          const text = validateChatText(data.text);
          if (!text) {
            ws.send(JSON.stringify({ type: 'chat:error', error: 'Empty message.' }));
            return;
          }
          const replyToId =
            typeof data.replyToId === 'string' ? data.replyToId.trim() : undefined;
          const message = createPublicChatMessageRecord(user, text, replyToId);
          broadcastPublicChatMessage(message);
        }
      } catch {
        // Ignore malformed WS JSON frames safely
      }
    });

    ws.on('close', () => {
      wsClients.delete(ws);
      broadcastPresence();
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      if (reqUrl.pathname === '/ws/community-chat') {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        hmr: hmrDisabled ? false : true,
        ws: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });

    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed?.code) {
            next();
            return;
          }
          const safeClient = transformed.code
            .replace(
              /transport\.connect\(createHMRHandler\([^)]*\)\);?/g,
              '/* HMR WebSocket disabled */',
            )
            .replace(
              /else throw new SendBeforeConnectError\("send was called before connect"\);/g,
              'else return;',
            );
          res.type('application/javascript').send(safeClient);
        } catch {
          next();
        }
      });
    }

    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`topazedent.hup server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
