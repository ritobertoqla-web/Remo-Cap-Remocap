import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Laptop,
  Link2,
  Monitor,
  Share2,
  Smartphone,
  Terminal,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { TranslationBundle } from '../utils/i18n';
import { copyTextReliable, shareAppLink } from '../utils/shareApp';
import { buildShareableAppUrl } from '../utils/studioRules';

interface AppDownloadSectionProps {
  t: TranslationBundle;
}

export function AppDownloadSection({ t }: AppDownloadSectionProps) {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isInIframe,
    isInAppBrowser,
    isPrivatePreview,
    chromeIntentUrl,
    install,
  } = usePWAInstall();
  const [showPhoneGuide, setShowPhoneGuide] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'shared'>('idle');
  const [serverPublicUrl, setServerPublicUrl] = useState('');
  const [serverPreviewHost, setServerPreviewHost] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/public-url', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { publicUrl?: string; isPreviewHost?: boolean } | null) => {
        if (!active || !data?.publicUrl) return;
        setServerPublicUrl(data.publicUrl);
        setServerPreviewHost(Boolean(data.isPreviewHost));
      })
      .catch(() => {
        // Fallback to window origin
      });
    return () => {
      active = false;
    };
  }, []);

  const localShareUrl =
    typeof window !== 'undefined'
      ? buildShareableAppUrl(window.location.origin, '/') || window.location.href
      : '';

  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname.startsWith('ais-dev-'));

  const appShareUrl =
    isLocalHost && serverPublicUrl
      ? serverPublicUrl
      : localShareUrl || serverPublicUrl;

  const showPublicNotice = isPrivatePreview || serverPreviewHost;

  async function handleCopyAppLink() {
    const ok = await copyTextReliable(appShareUrl);
    if (ok) {
      setCopyStatus('copied');
      window.setTimeout(() => setCopyStatus('idle'), 2400);
    }
  }

  async function handleShareAppLink() {
    const outcome = await shareAppLink({
      url: appShareUrl,
      title: 'topazedent.hup — Manual 8K Video Enhancement Studio',
      text: 'Send raw videos up to 8K for manual quality enhancement on topazedent.hup:',
    });
    if (outcome === 'copied' || outcome === 'shared') {
      setCopyStatus(outcome);
      window.setTimeout(() => setCopyStatus('idle'), 2400);
    }
  }

  async function handleAndroidInstallClick() {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowPhoneGuide(true);
      }
      return;
    }
    setShowPhoneGuide((prev) => !prev);
  }

  return (
    <section
      id="download-app"
      className="border-t border-zinc-800/80 bg-[#0B0B0E] py-20"
    >
      <div className="mx-auto max-w-6xl px-6">
        <div className="max-w-3xl space-y-3">
          <div className="text-xs font-semibold uppercase tracking-widest text-amber-400">
            {t.appSectionKicker}
          </div>
          <h2 className="font-display text-3xl font-bold tracking-tight text-zinc-100 sm:text-4xl">
            {t.appSectionTitle}
          </h2>
          <p className="text-sm leading-relaxed text-zinc-400 sm:text-base">
            {t.appSectionSubtitle}
          </p>
        </div>

        {isInstalled && (
          <div className="mt-6 flex items-center gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{t.appStandaloneActive}</span>
          </div>
        )}

        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          {/* Android / Mobile Standalone App Card */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-800 bg-[#111114] p-6 sm:p-8">
            <div>
              <div className="flex items-center gap-4">
                <img
                  src="/pwa-192x192.png"
                  alt="topazedent.hup app icon"
                  width={56}
                  height={56}
                  className="h-14 w-14 shrink-0 rounded-xl border border-zinc-700/80 object-cover"
                />
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400">
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>Android · iOS</span>
                  </div>
                  <h3 className="mt-1 font-display text-xl font-bold text-zinc-100">
                    {t.appAndroidTitle}
                  </h3>
                </div>
              </div>

              <p className="mt-4 text-sm leading-relaxed text-zinc-400">
                {t.appAndroidApkDesc}
              </p>

              <div className="mt-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs font-mono text-emerald-300">
                {t.appAndroidApkBadge}
              </div>

              {(showPhoneGuide || isInAppBrowser || isPrivatePreview) && (
                <div className="mt-4 rounded-xl border border-zinc-800 bg-[#09090B] p-4 space-y-3">
                  {showPhoneGuide && (
                    <div>
                      <div className="text-xs font-semibold text-zinc-200">
                        {t.appAndroidGuideTitle}
                      </div>
                      <ol className="mt-2 space-y-1.5 text-xs leading-relaxed text-zinc-300">
                        {isIOS ? (
                          <>
                            <li>1. {t.appIOSStep1}</li>
                            <li>2. {t.appIOSStep2}</li>
                          </>
                        ) : (
                          <>
                            <li>1. {t.appAndroidStep1}</li>
                            <li>2. {t.appAndroidStep2}</li>
                          </>
                        )}
                      </ol>
                    </div>
                  )}

                  {!isIOS && (
                    <p className="text-xs leading-relaxed text-amber-300/90 border-t border-zinc-800/80 pt-2.5 first:border-t-0 first:pt-0">
                      {t.appAndroidFixHint}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-6 flex flex-col gap-3">
              <a
                href="/api/app-launcher/android"
                download="topazedent-hup.apk"
                data-testid="download-android-apk-btn"
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-3 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
              >
                <Download className="h-4 w-4" />
                <span>{t.appAndroidApkBtn}</span>
              </a>

              {!isInstalled && (
                <button
                  type="button"
                  onClick={() => void handleAndroidInstallClick()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors cursor-pointer"
                >
                  <Smartphone className="h-3.5 w-3.5 text-amber-400" />
                  <span>
                    {isInstallable
                      ? t.appAndroidInstallBtn
                      : showPhoneGuide
                        ? t.appAndroidInstallBtn
                        : t.appAndroidGuideBtn}
                  </span>
                </button>
              )}

              {isAndroid && chromeIntentUrl && !isInstalled && (
                <a
                  href={chromeIntentUrl}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-amber-300 hover:border-amber-500 hover:bg-zinc-900 transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
                  <span>{t.appOpenInChrome}</span>
                </a>
              )}

              {isInIframe && !isInstalled && (
                <a
                  href="/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:border-amber-500/60 hover:text-zinc-100 transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
                  <span>{t.appOpenStandaloneTab}</span>
                </a>
              )}
            </div>
          </div>

          {/* PC Desktop App Card */}
          <div className="flex flex-col justify-between rounded-2xl border border-zinc-800 bg-[#111114] p-6 sm:p-8">
            <div>
              <div className="flex items-center gap-4">
                <img
                  src="/pwa-192x192.png"
                  alt="topazedent.hup desktop app icon"
                  width={56}
                  height={56}
                  className="h-14 w-14 shrink-0 rounded-xl border border-zinc-700/80 object-cover"
                />
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400">
                    <Laptop className="h-3.5 w-3.5" />
                    <span>Windows · macOS · Linux</span>
                  </div>
                  <h3 className="mt-1 font-display text-xl font-bold text-zinc-100">
                    {t.appPcTitle}
                  </h3>
                </div>
              </div>

              <p className="mt-4 text-sm leading-relaxed text-zinc-400">
                {t.appPcDesc}
              </p>

              <p className="mt-3 text-xs text-zinc-500">{t.appPcNote}</p>
            </div>

            <div className="mt-6 space-y-2.5">
              {isInstallable && !isInstalled && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-3 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
                >
                  <Download className="h-4 w-4" />
                  <span>{t.appPcInstallBtn}</span>
                </button>
              )}

              <div className="grid gap-2.5 sm:grid-cols-1">
                <a
                  href="/api/app-launcher/windows"
                  download="topazedent-hup-windows-app.bat"
                  className="flex items-center justify-between rounded-lg border border-zinc-800 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-zinc-100 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Monitor className="h-3.5 w-3.5 text-amber-400" />
                    <span>{t.appPcDownloadWin}</span>
                  </span>
                  <Download className="h-3.5 w-3.5 text-zinc-400" />
                </a>

                <a
                  href="/api/app-launcher/mac"
                  download="topazedent-hup-mac-app.command"
                  className="flex items-center justify-between rounded-lg border border-zinc-800 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-zinc-100 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Laptop className="h-3.5 w-3.5 text-amber-400" />
                    <span>{t.appPcDownloadMac}</span>
                  </span>
                  <Download className="h-3.5 w-3.5 text-zinc-400" />
                </a>

                <a
                  href="/api/app-launcher/linux"
                  download="topazedent-hup.desktop"
                  className="flex items-center justify-between rounded-lg border border-zinc-800 bg-[#09090B] px-4 py-2.5 text-xs font-semibold text-zinc-100 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Terminal className="h-3.5 w-3.5 text-amber-400" />
                    <span>{t.appPcDownloadLinux}</span>
                  </span>
                  <Download className="h-3.5 w-3.5 text-zinc-400" />
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* Copy or Share Direct App Link Card */}
        <div className="mt-6 rounded-2xl border border-zinc-800 bg-[#111114] p-6 sm:p-7">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-xl space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
                <Link2 className="h-4 w-4" />
                <span>{t.shareCardTitle}</span>
              </div>
              <p className="text-xs leading-relaxed text-zinc-400 sm:text-sm">
                {t.shareCardSubtitle}
              </p>
              {showPublicNotice ? (
                <p
                  data-testid="share-public-notice"
                  className="text-xs leading-relaxed text-emerald-300/90"
                >
                  {t.sharePublicNotice}
                </p>
              ) : null}
            </div>

            <div className="flex flex-1 flex-col gap-2.5 sm:flex-row sm:items-center lg:max-w-xl">
              <label htmlFor="shareable-app-url-input" className="sr-only">
                {t.shareCardTitle}
              </label>
              <input
                id="shareable-app-url-input"
                type="text"
                readOnly
                dir="ltr"
                value={appShareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 rounded-lg border border-zinc-800 bg-[#09090B] px-3.5 py-2.5 font-mono text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyAppLink()}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-xs font-semibold text-zinc-100 hover:border-amber-500/60 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copyStatus === 'copied' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{t.shareAppCopied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-amber-400" />
                      <span>{t.copyLinkBtn}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleShareAppLink()}
                  className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copyStatus === 'shared' ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>{t.shareAppShared}</span>
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" />
                      <span>{t.shareNowBtn}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
