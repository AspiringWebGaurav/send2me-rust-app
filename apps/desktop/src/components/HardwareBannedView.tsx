import React, { useState } from 'react';
import { ArrowRight, Check, Copy, FileText, Mail, Shield } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useHardwareBanStore } from '../stores/useHardwareBanStore';

const TERMS_URL = 'https://s2m.apps.gauravpatil.site/terms';
const POLICIES_URL = 'https://s2m.apps.gauravpatil.site/privacy';
const HARDWARE_PATCH_URL = 'https://s2m.apps.gauravpatil.site/terms#anti-tampering';

export const HardwareBannedView: React.FC = () => {
  const { hwid, banReason } = useHardwareBanStore();
  const [copied, setCopied] = useState(false);

  const handleCopyHwid = () => {
    if (!hwid) return;
    navigator.clipboard.writeText(hwid);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const openExternal = (url: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

  const subtitle =
    banReason ||
    'This is hardware patched. Formatting System and reinstalling App will not bypass this.';

  return (
    <div className="flex-1 w-full h-full bg-white dark:bg-zinc-950 flex flex-col justify-between overflow-hidden select-none">
      {/* Top Status Strip (1:1 Downex) */}
      <div className="h-11 px-6 border-b border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-between bg-zinc-50/70 dark:bg-zinc-900/50 shrink-0">
        <div className="flex items-center gap-2 text-xs font-mono-tabular font-semibold tracking-wider text-zinc-500 dark:text-zinc-400">
          <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
          <span className="uppercase">DEVICE STATUS</span>
        </div>
        <div className="text-[10.5px] font-mono-tabular text-red-600 dark:text-red-400 font-semibold uppercase tracking-widest">
          ACCESS RESTRICTED
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 py-4 text-center relative overflow-y-auto space-y-5">
        <div className="flex flex-col items-center max-w-[620px]">
          <div className="mb-3">
            <span className="inline-flex items-center px-6 py-1.5 bg-red-500 text-white font-mono-tabular text-[12px] font-black uppercase tracking-widest rounded-xs shadow-xs">
              BAN!
            </span>
          </div>

          <h1 className="text-[17px] sm:text-[18px] font-bold text-zinc-950 dark:text-zinc-50 tracking-tight mb-2">
            You have been banned from ADMIN
          </h1>

          <p className="text-[12px] font-sans text-zinc-700 dark:text-zinc-300 font-medium leading-relaxed text-center">
            {subtitle ===
            'This is hardware patched. Formatting System and reinstalling App will not bypass this.' ? (
              <>
                <span className="font-semibold text-zinc-950 dark:text-white">
                  This is hardware patched.
                </span>{' '}
                Formatting System and reinstalling App will not bypass this.
              </>
            ) : (
              <span>{subtitle}</span>
            )}{' '}
            <a
              href={HARDWARE_PATCH_URL}
              onClick={openExternal(HARDWARE_PATCH_URL)}
              className="text-zinc-950 dark:text-white hover:text-red-600 dark:hover:text-red-400 font-semibold underline underline-offset-3 cursor-pointer font-mono-tabular text-[11px] inline-flex items-center gap-0.5 ml-0.5"
            >
              <span>Read more</span>
              <ArrowRight className="w-3 h-3 stroke-[2.2]" />
            </a>
          </p>
        </div>

        {/* 2-Column Flat Hairline Info Strip */}
        <div className="w-full max-w-[540px] grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-zinc-200/80 dark:divide-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50/60 dark:bg-zinc-900/40 rounded-xs text-left">
          <div className="px-4 py-3 space-y-1">
            <div className="text-[9.5px] font-mono-tabular font-bold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              App Access
            </div>
            <p className="text-[11.5px] font-sans text-zinc-700 dark:text-zinc-300 leading-snug">
              Transfers and folder sync are paused. Files already saved on your PC remain safe.
            </p>
          </div>
          <div className="px-4 py-3 space-y-1">
            <div className="text-[9.5px] font-mono-tabular font-bold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
              How to Appeal
            </div>
            <p className="text-[11.5px] font-sans text-zinc-700 dark:text-zinc-300 leading-snug">
              Copy your ID in the footer below and email it to Owner Contact for review.
            </p>
          </div>
        </div>

        {/* Legal Links */}
        <div className="flex items-center justify-center gap-3 text-xs font-mono-tabular">
          <a
            href={TERMS_URL}
            onClick={openExternal(TERMS_URL)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xs bg-zinc-100 hover:bg-zinc-200/80 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50 transition-colors cursor-pointer border border-zinc-200 dark:border-zinc-800 text-[11px] font-medium"
          >
            <FileText className="w-3 h-3" />
            <span>Terms</span>
          </a>
          <span className="text-zinc-300 dark:text-zinc-700">&bull;</span>
          <a
            href={POLICIES_URL}
            onClick={openExternal(POLICIES_URL)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xs bg-zinc-100 hover:bg-zinc-200/80 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50 transition-colors cursor-pointer border border-zinc-200 dark:border-zinc-800 text-[11px] font-medium"
          >
            <Shield className="w-3 h-3" />
            <span>Policies</span>
          </a>
        </div>

        <div className="text-[11.5px] font-mono-tabular text-zinc-600 dark:text-zinc-400 flex items-center justify-center gap-1.5">
          <Mail className="w-3.5 h-3.5 text-zinc-400" />
          <span>Owner Contact:</span>
          <a
            href="mailto:hello@gauravpatil.site"
            className="text-zinc-950 dark:text-zinc-100 hover:text-red-600 dark:hover:text-red-400 hover:underline font-semibold"
          >
            hello@gauravpatil.site
          </a>
        </div>
      </div>

      {/* Bottom Footer HWID Strip */}
      <div className="h-10 px-6 border-t border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-center text-xs font-mono-tabular text-zinc-500 shrink-0 bg-zinc-50/50 dark:bg-zinc-900/30">
        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase font-semibold text-zinc-400 tracking-wider">
            ID:
          </span>
          <span className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200 select-all">
            {hwid || 'DETECTING...'}
          </span>
          <button
            type="button"
            onClick={handleCopyHwid}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-[10px] font-mono hover:bg-zinc-100 dark:hover:bg-zinc-700 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-500" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
