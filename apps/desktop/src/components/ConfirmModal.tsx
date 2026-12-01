import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Sparkles, X } from 'lucide-react';
import { useSettingsStore } from '../stores/useSettingsStore';

interface ConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  isBusy?: boolean;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  isBusy = false,
}) => {
  const animationsEnabled = useSettingsStore((s) => s.settings?.animationsEnabled !== false);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, isBusy, onClose]);

  const isDanger = tone === 'danger';

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
        >
          <motion.div
            initial={animationsEnabled ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            exit={animationsEnabled ? { opacity: 0 } : undefined}
            transition={{ duration: 0.14 }}
            onClick={() => {
              if (!isBusy) onClose();
            }}
            className="fixed inset-0 bg-zinc-950/45 dark:bg-black/65 backdrop-blur-[2px]"
          />

          <motion.div
            initial={animationsEnabled ? { opacity: 0, scale: 0.96, y: 6 } : false}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={animationsEnabled ? { opacity: 0, scale: 0.96, y: 6 } : undefined}
            transition={
              animationsEnabled
                ? { type: 'spring', stiffness: 420, damping: 30 }
                : { duration: 0 }
            }
            className="relative z-10 w-full max-w-[360px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xl p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div
                  className={`w-8 h-8 rounded-md border flex items-center justify-center shrink-0 ${
                    isDanger
                      ? 'border-red-200 bg-red-50 text-red-600 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-400'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                  }`}
                >
                  {isDanger ? (
                    <AlertTriangle className="w-4 h-4" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3
                    id="confirm-modal-title"
                    className="text-[13.5px] font-bold text-zinc-950 dark:text-zinc-50 leading-snug"
                  >
                    {title}
                  </h3>
                  <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
                    {description}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={onClose}
                aria-label="Close modal"
                className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={onClose}
                className="h-8 px-3 rounded border border-zinc-200 dark:border-zinc-700 text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onConfirm()}
                className={`h-8 px-3.5 rounded text-[11.5px] font-mono-tabular font-bold uppercase tracking-wider cursor-pointer disabled:opacity-50 ${
                  isDanger
                    ? 'bg-red-600 hover:bg-red-700 text-white'
                    : 'bg-zinc-950 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950'
                }`}
              >
                {isBusy ? 'Working...' : confirmLabel}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
