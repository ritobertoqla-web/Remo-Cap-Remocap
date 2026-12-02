import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  Clapperboard,
  Crown,
  Download,
  Film,
  FolderArchive,
  Lock,
  MessageSquare,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import { AccountModal } from './components/AccountModal';
import { AdminVaultModal } from './components/AdminVaultModal';
import { AepConverterSection } from './components/AepConverterSection';
import { AiFootballEditSection } from './components/AiFootballEditSection';
import { AiUpscaleSection } from './components/AiUpscaleSection';
import { AppDownloadSection } from './components/AppDownloadSection';
import { BookingSection } from './components/BookingSection';
import { CommunitySection } from './components/CommunitySection';
import { HeroSection } from './components/HeroSection';
import { Navbar } from './components/Navbar';
import { OwnerChatSection } from './components/OwnerChatSection';
import { OfflineIndicator } from './components/PWAInstallButton';
import { PublicChatSection } from './components/PublicChatSection';
import { ShowcaseSpecsSection } from './components/ShowcaseSpecsSection';
import { StudioUtilityBar } from './components/StudioUtilityBar';
import { ThemeDecorModal } from './components/ThemeDecorModal';
import { TrackingSection } from './components/TrackingSection';
import { UploadSection } from './components/UploadSection';
import { WorkspaceTabsBar } from './components/WorkspaceTabsBar';
import type {
  AePropertySnapshot,
  IntakeWindowStatus,
  StudioThemeConfig,
  StudioView,
  SupportedLanguage,
  UserProfilePublic,
} from './types/studio';
import { getTranslations } from './utils/i18n';
import {
  getLanguageDirection,
  parseStudioViewFromHash,
} from './utils/studioRules';
import {
  DEFAULT_THEME_CONFIG,
  applyThemeToDocument,
  sanitizeThemeConfig,
} from './utils/themeDecor';

const THEME_STORAGE_KEY = 'topazedent_theme_v1';
const USER_TOKEN_STORAGE_KEY = 'topazedent_user_token_v1';

export default function App() {
  const [lang, setLang] = useState<SupportedLanguage>('en');
  const [theme, setTheme] = useState<StudioThemeConfig>(() => {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      return saved ? sanitizeThemeConfig(JSON.parse(saved)) : DEFAULT_THEME_CONFIG;
    } catch {
      return DEFAULT_THEME_CONFIG;
    }
  });
  const [isDecorOpen, setIsDecorOpen] = useState(false);

  const [activeView, setActiveView] = useState<StudioView>(() =>
    parseStudioViewFromHash(window.location.hash),
  );
  const [intake, setIntake] = useState<IntakeWindowStatus | null>(null);
  const [studioClock, setStudioClock] = useState('');
  const [jobsRefreshTick, setJobsRefreshTick] = useState(0);
  const [isVaultOpen, setIsVaultOpen] = useState(false);

  const [userToken, setUserToken] = useState<string>(() => {
    try {
      return window.localStorage.getItem(USER_TOKEN_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [currentUser, setCurrentUser] = useState<UserProfilePublic | null>(
    null,
  );
  const [isAccountOpen, setIsAccountOpen] = useState(false);

  const [vips, setVips] = useState<UserProfilePublic[]>([]);
  const [leaderboard, setLeaderboard] = useState<UserProfilePublic[]>([]);
  const [pendingAepSnapshot, setPendingAepSnapshot] = useState<{
    snapshot: AePropertySnapshot;
    fileName: string;
    seq: number;
  } | null>(null);

  const t = getTranslations(lang);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = getLanguageDirection(lang);
  }, [lang]);

  useEffect(() => {
    applyThemeToDocument(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
    } catch {
      // Ignore storage error
    }
  }, [theme]);

  useEffect(() => {
    try {
      if (userToken) {
        window.localStorage.setItem(USER_TOKEN_STORAGE_KEY, userToken);
      } else {
        window.localStorage.removeItem(USER_TOKEN_STORAGE_KEY);
      }
    } catch {
      // Ignore storage error
    }
  }, [userToken]);

  const refreshStudioStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/studio/status');
      if (!res.ok) return;
      const data = await res.json();
      setIntake(data.intake);
      setStudioClock(data.studioClockFormatted || '');
    } catch {
      // Silent retry on next interval
    }
  }, []);

  const refreshCommunity = useCallback(async () => {
    try {
      const res = await fetch('/api/community');
      if (!res.ok) return;
      const data = await res.json();
      const fetchedVips: UserProfilePublic[] = data.vips || [];
      const fetchedLeaderboard: UserProfilePublic[] = data.leaderboard || [];
      setVips(fetchedVips);
      setLeaderboard(fetchedLeaderboard);
    } catch {
      // Silent retry
    }
  }, []);

  const refreshCurrentUser = useCallback(async () => {
    if (!userToken) {
      setCurrentUser(null);
      return;
    }
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      if (res.status === 401 || res.status === 404) {
        setUserToken('');
        setCurrentUser(null);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (data.user) setCurrentUser(data.user);
    } catch {
      // Silent retry
    }
  }, [userToken]);

  useEffect(() => {
    void refreshCurrentUser();
  }, [refreshCurrentUser]);

  useEffect(() => {
    void refreshStudioStatus();
    const interval = window.setInterval(() => {
      void refreshStudioStatus();
    }, 1000);
    return () => window.clearInterval(interval);
  }, [refreshStudioStatus]);

  useEffect(() => {
    void refreshCommunity();
    const interval = window.setInterval(() => {
      void refreshCommunity();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [refreshCommunity]);

  useEffect(() => {
    if (window.location.hash === '#vault') {
      setIsVaultOpen(true);
    }
    const handleHashChange = () => {
      if (window.location.hash === '#vault') {
        setIsVaultOpen(true);
        return;
      }
      setActiveView(parseStudioViewFromHash(window.location.hash));
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault();
        setIsVaultOpen(true);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  function selectView(view: StudioView) {
    setActiveView(view);
    const targetHash = `#${view}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleActivityRefresh() {
    void refreshCommunity();
    void refreshCurrentUser();
  }

  const featureCards: Array<{
    view: StudioView;
    title: string;
    subtitle: string;
    icon: typeof Upload;
  }> = [
    {
      view: 'ai-upscale',
      title: t.navAiUpscale,
      subtitle: t.aiUpscaleSubtitle,
      icon: Sparkles,
    },
    {
      view: 'ai-edit',
      title: t.navAiEdit,
      subtitle: t.aiEditSubtitle,
      icon: Clapperboard,
    },
    {
      view: 'aep-converter',
      title: t.navAepConverter,
      subtitle: t.aepConverterSubtitle,
      icon: FolderArchive,
    },
    {
      view: 'submit',
      title: t.navSubmit,
      subtitle: t.submitSubtitle,
      icon: Upload,
    },
    {
      view: 'results',
      title: t.navTrack,
      subtitle: t.trackSubtitle,
      icon: Film,
    },
    {
      view: 'reserve',
      title: t.navReserve,
      subtitle: t.reserveSubtitle,
      icon: CalendarClock,
    },
    {
      view: 'public-chat',
      title: t.navPublicChat,
      subtitle: t.publicChatSubtitle,
      icon: Users,
    },
    {
      view: 'community',
      title: t.navCommunity,
      subtitle: t.vipSubtitle,
      icon: Crown,
    },
    {
      view: 'chat',
      title: t.navChat,
      subtitle: t.chatSubtitle,
      icon: MessageSquare,
    },
    {
      view: 'app',
      title: t.navApps,
      subtitle: t.appSectionSubtitle,
      icon: Download,
    },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#09090B] text-zinc-100">
      <Navbar t={t} activeView={activeView} onSelectView={selectView} />

      <StudioUtilityBar
        lang={lang}
        onChangeLang={setLang}
        t={t}
        currentUser={currentUser}
        onOpenAccount={() => setIsAccountOpen(true)}
        onOpenDecor={() => setIsDecorOpen(true)}
        onOpenDownload={() => selectView('app')}
      />

      <WorkspaceTabsBar
        t={t}
        activeView={activeView}
        onSelectView={selectView}
      />

      <main className="flex-1">
        {activeView === 'home' ? (
          <>
            <HeroSection
              t={t}
              intake={intake}
              studioClock={studioClock}
              onStartUpload={() => selectView('submit')}
              onOpenReserve={() => selectView('reserve')}
              onOpenTracking={() => selectView('results')}
            />

            <ShowcaseSpecsSection t={t} />

            <section className="border-b border-zinc-800/80 bg-[#09090B]">
              <div className="mx-auto max-w-6xl px-6 py-14 space-y-6">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                  {featureCards.map((card) => {
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.view}
                        type="button"
                        onClick={() => selectView(card.view)}
                        className="group flex flex-col justify-between gap-4 rounded-2xl border border-zinc-800 bg-[#111114] p-6 text-start hover:border-amber-500/50 hover:bg-zinc-900/70 transition-colors cursor-pointer"
                      >
                        <div className="space-y-3">
                          <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-amber-400">
                            <Icon className="h-5 w-5" />
                          </div>
                          <h3 className="font-display text-base font-bold text-zinc-100">
                            {card.title}
                          </h3>
                          <p className="text-xs leading-relaxed text-zinc-400 line-clamp-2">
                            {card.subtitle}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-400 group-hover:translate-x-0.5 transition-transform">
                          <span>{card.title}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          </>
        ) : activeView === 'ai-upscale' ? (
          <AiUpscaleSection
            t={t}
            userToken={userToken}
            currentUser={currentUser}
          />
        ) : activeView === 'ai-edit' ? (
          <AiFootballEditSection
            t={t}
            userToken={userToken}
            currentUser={currentUser}
            pendingSnapshot={pendingAepSnapshot}
          />
        ) : activeView === 'aep-converter' ? (
          <AepConverterSection
            t={t}
            onSendSnapshotToEdit={(snapshot, fileName) => {
              setPendingAepSnapshot((prev) => ({
                snapshot,
                fileName,
                seq: (prev?.seq ?? 0) + 1,
              }));
              selectView('ai-edit');
            }}
          />
        ) : activeView === 'submit' ? (
          <UploadSection
            t={t}
            intake={intake}
            currentUser={currentUser}
            userToken={userToken}
            onOpenAccount={() => setIsAccountOpen(true)}
            onViewMyVideos={() => selectView('results')}
            onSubmitted={() => {
              setJobsRefreshTick((prev) => prev + 1);
              handleActivityRefresh();
            }}
          />
        ) : activeView === 'results' ? (
          <TrackingSection
            t={t}
            currentUser={currentUser}
            userToken={userToken}
            refreshTrigger={jobsRefreshTick}
            onOpenAccount={() => setIsAccountOpen(true)}
          />
        ) : activeView === 'reserve' ? (
          <BookingSection
            t={t}
            currentUser={currentUser}
            userToken={userToken}
            onOpenAccount={() => setIsAccountOpen(true)}
            onBooked={handleActivityRefresh}
          />
        ) : activeView === 'public-chat' ? (
          <PublicChatSection
            t={t}
            currentUser={currentUser}
            userToken={userToken}
            onOpenAccount={() => setIsAccountOpen(true)}
            onMessageSent={handleActivityRefresh}
          />
        ) : activeView === 'community' ? (
          <CommunitySection
            t={t}
            vips={vips}
            leaderboard={leaderboard}
            onOpenPublicChat={() => selectView('public-chat')}
          />
        ) : activeView === 'chat' ? (
          <OwnerChatSection
            t={t}
            currentUser={currentUser}
            userToken={userToken}
            onOpenAccount={() => setIsAccountOpen(true)}
            onMessageSent={handleActivityRefresh}
            onOpenPublicChat={() => selectView('public-chat')}
          />
        ) : (
          <AppDownloadSection t={t} />
        )}
      </main>

      <footer className="bg-[#09090B]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-xs text-zinc-500">
          <div>{t.footerText}</div>

          <button
            type="button"
            onClick={() => setIsVaultOpen(true)}
            aria-label="Open Secret Admin Vault"
            className="flex items-center gap-1.5 text-zinc-600 hover:text-zinc-300 transition-colors cursor-pointer"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>{t.footerVault}</span>
          </button>
        </div>
      </footer>

      <AdminVaultModal
        isOpen={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
        onIntakeChanged={() => void refreshStudioStatus()}
        onCommunityChanged={handleActivityRefresh}
      />

      <AccountModal
        isOpen={isAccountOpen}
        onClose={() => setIsAccountOpen(false)}
        currentUser={currentUser}
        userToken={userToken}
        onAuthSuccess={(user, token) => {
          try {
            window.localStorage.setItem(USER_TOKEN_STORAGE_KEY, token);
          } catch {
            // Ignore storage error
          }
          setCurrentUser(user);
          setUserToken(token);
          setIsAccountOpen(false);
          void refreshCommunity();
        }}
        onUserUpdated={(user) => {
          setCurrentUser(user);
          void refreshCommunity();
        }}
        onLogout={() => {
          try {
            window.localStorage.removeItem(USER_TOKEN_STORAGE_KEY);
          } catch {
            // Ignore storage error
          }
          setUserToken('');
          setCurrentUser(null);
          setIsAccountOpen(false);
        }}
      />

      <ThemeDecorModal
        isOpen={isDecorOpen}
        onClose={() => setIsDecorOpen(false)}
        t={t}
        theme={theme}
        onChangeTheme={setTheme}
      />

      <OfflineIndicator t={t} />
    </div>
  );
}
