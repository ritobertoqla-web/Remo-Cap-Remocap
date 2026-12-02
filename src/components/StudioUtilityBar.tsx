import { Check, Crown, Globe, Palette, Share2, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SupportedLanguage, UserProfilePublic } from '../types/studio';
import { LANGUAGE_OPTIONS, type TranslationBundle } from '../utils/i18n';
import { shareAppLink } from '../utils/shareApp';
import { buildShareableAppUrl } from '../utils/studioRules';
import { PWAInstallButton } from './PWAInstallButton';

interface StudioUtilityBarProps {
  lang: SupportedLanguage;
  onChangeLang: (lang: SupportedLanguage) => void;
  t: TranslationBundle;
  currentUser: UserProfilePublic | null;
  onOpenAccount: () => void;
  onOpenDecor: () => void;
  onOpenDownload: () => void;
}

export function StudioUtilityBar({
  lang,
  onChangeLang,
  t,
  currentUser,
  onOpenAccount,
  onOpenDecor,
  onOpenDownload,
}: StudioUtilityBarProps) {
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'shared'>(
    'idle',
  );

  const [avatarFailed, setAvatarFailed] = useState(false);

  const [serverPublicUrl, setServerPublicUrl] = useState('');

  useEffect(() => {
    setAvatarFailed(false);
  }, [currentUser?.avatarUrl]);

  useEffect(() => {
    let active = true;
    fetch('/api/public-url', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { publicUrl?: string } | null) => {
        if (active && data?.publicUrl) {
          setServerPublicUrl(data.publicUrl);
        }
      })
      .catch(() => {
        // Fallback to window origin
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleShareOrCopy() {
    const localUrl =
      buildShareableAppUrl(window.location.origin, '/') || window.location.href;
    const isLocalOrDev =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname.startsWith('ais-dev-');
    const shareUrl =
      isLocalOrDev && serverPublicUrl ? serverPublicUrl : localUrl || serverPublicUrl;
    const outcome = await shareAppLink({
      url: shareUrl,
      title: 'topazedent.hup — Manual 8K Video Enhancement Studio',
      text: 'Send raw videos up to 8K for manual quality enhancement on topazedent.hup:',
    });
    if (outcome === 'copied' || outcome === 'shared') {
      setShareState(outcome);
      window.setTimeout(() => setShareState('idle'), 2400);
    } else {
      onOpenDownload();
    }
  }

  return (
    <div className="border-b border-zinc-800/60 bg-[#0C0C0F]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-2.5">
        <button
          type="button"
          onClick={onOpenAccount}
          className="flex items-center gap-2.5 rounded-lg border border-zinc-800 bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-700 hover:bg-zinc-900 transition-colors cursor-pointer"
        >
          {currentUser?.avatarUrl && !avatarFailed ? (
            <img
              key={currentUser.avatarUrl}
              src={currentUser.avatarUrl}
              alt={currentUser.displayName}
              referrerPolicy="no-referrer"
              onError={() => setAvatarFailed(true)}
              className="h-5 w-5 rounded-full object-cover"
            />
          ) : (
            <User className="h-3.5 w-3.5 text-amber-400" />
          )}
          <span>
            {currentUser ? currentUser.displayName : t.accountSignInBtn}
          </span>
          {currentUser?.isVip ? (
            <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
              <Crown className="h-3.5 w-3.5" />
              <span>VIP</span>
            </span>
          ) : null}
        </button>

        <div className="flex flex-wrap items-center gap-3">
          <PWAInstallButton t={t} onOpenDownloadSection={onOpenDownload} />

          <button
            type="button"
            onClick={() => void handleShareOrCopy()}
            className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {shareState !== 'idle' ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Share2 className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span>
              {shareState === 'copied'
                ? t.shareAppCopied
                : shareState === 'shared'
                  ? t.shareAppShared
                  : t.shareAppBtn}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenDecor}
            className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-500/60 hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            <Palette className="h-3.5 w-3.5 text-amber-400" />
            <span>{t.customizeBtn}</span>
          </button>

          <div className="flex items-center gap-2">
            <Globe className="h-3.5 w-3.5 text-zinc-400" />
            <label
              htmlFor="language-selector"
              className="text-xs text-zinc-400 whitespace-nowrap"
            >
              {t.languageLabel}
            </label>
            <select
              id="language-selector"
              value={lang}
              onChange={(e) => onChangeLang(e.target.value as SupportedLanguage)}
              className="rounded-lg border border-zinc-800 bg-[#111114] px-2.5 py-1.5 text-xs font-medium text-zinc-100 focus:border-amber-500 focus:outline-none cursor-pointer"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
