import { useState, useEffect } from "react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { ShieldCheck, Monitor } from "lucide-react";

interface BindTermsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRespond: (accept: boolean) => void;
  remoteDeviceName: string;
  remoteOs: string;
  localDeviceName: string;
  localOs: string;
  isSender: boolean;
}

export function BindTermsModal({
  isOpen,
  onClose,
  onRespond,
  remoteDeviceName,
  remoteOs,
  localDeviceName,
  localOs,
  isSender,
}: BindTermsModalProps) {
  const [agreed, setAgreed] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setAgreed(false);
    }
  }, [isOpen, isSender, remoteDeviceName]);

  const handleRespond = (accept: boolean) => {
    onRespond(accept);
    setTimeout(() => setAgreed(false), 300);
  };

  const title = isSender ? "Finalize Connection" : "Connection Request";
  const desc = isSender
    ? `Almost there! To complete the connection with ${remoteDeviceName}, please agree to the secure connection terms.`
    : `${remoteDeviceName} wants to establish a secure folder sync connection with your device.`;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      showCloseButton={false}
      dismissible={false}
      className="max-w-lg p-4 sm:p-4 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-xl border border-zinc-200 dark:border-zinc-800"
    >
      <div className="flex flex-col space-y-3">
        
        {/* Header */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold leading-tight">{title}</h2>
            <p className="text-xs text-muted-foreground leading-snug mt-0.5">{desc}</p>
          </div>
        </div>

        {/* Dynamic Connection Animation */}
        <div className="w-full h-20 rounded-xl bg-secondary/20 border border-border flex items-center justify-center overflow-hidden relative">
          <div className="absolute inset-0 opacity-10 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-primary via-transparent to-transparent pointer-events-none animate-pulse" />
          
          <div className="flex items-center justify-center gap-5 w-full px-5 relative z-10">
            {/* Local Device */}
            <div className="flex flex-col items-center min-w-0 flex-1">
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center mb-1 shadow-[0_0_12px_hsl(var(--primary)/0.2)]">
                <Monitor className="w-4 h-4 text-primary" />
              </div>
              <span className="text-[11px] font-semibold truncate w-full text-center leading-tight">{localDeviceName}</span>
              <span className="text-[9.5px] text-muted-foreground uppercase leading-tight">{localOs}</span>
            </div>

            {/* Animated Connection Link */}
            <div className="flex-1 flex items-center justify-center relative">
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-full h-0.5 bg-border rounded-full" />
              </div>
              <div className="absolute flex items-center justify-center space-x-1.5">
                <div className="w-1.5 h-1.5 rounded-full bg-primary animate-[bounce_1.5s_infinite]" />
                <div className="w-1.5 h-1.5 rounded-full bg-primary animate-[bounce_1.5s_infinite_0.2s]" />
                <div className="w-1.5 h-1.5 rounded-full bg-primary animate-[bounce_1.5s_infinite_0.4s]" />
              </div>
            </div>

            {/* Remote Device */}
            <div className="flex flex-col items-center min-w-0 flex-1">
              <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center mb-1 shadow-[0_0_12px_hsl(var(--secondary-foreground)/0.1)]">
                <Monitor className="w-4 h-4 text-foreground/80" />
              </div>
              <span className="text-[11px] font-semibold truncate w-full text-center leading-tight">{remoteDeviceName}</span>
              <span className="text-[9.5px] text-muted-foreground uppercase leading-tight">{remoteOs}</span>
            </div>
          </div>
        </div>

        {/* Terms of Service Box */}
        <div className="bg-secondary/30 rounded-xl border px-3.5 py-2.5 text-[11px] text-muted-foreground leading-snug space-y-1.5">
          <p className="font-semibold text-foreground text-xs">Secure Peer-to-Peer Connection Terms</p>
          <p>
            By accepting this bind, you establish an encrypted P2P folder sync connection with <strong>{remoteDeviceName}</strong>:
          </p>
          <ul className="list-disc pl-4 space-y-0.5">
            <li>End-to-end encrypted direct P2P sync (strict 1-to-1 mirror).</li>
            <li className="text-danger font-medium">Deletions are PERMANENT across all devices (no recycle bin).</li>
            <li>You can unbind and revoke access at any time from Sync.</li>
          </ul>
        </div>

        {/* Checkbox */}
        <label className="flex items-center space-x-2.5 cursor-pointer group">
          <div className="relative flex items-center">
            <input
              type="checkbox"
              className="peer sr-only"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
            />
            <div className="w-4 h-4 border-2 rounded border-muted-foreground/30 peer-checked:border-primary peer-checked:bg-primary transition-colors flex items-center justify-center">
              <svg className={`w-3 h-3 text-primary-foreground transition-opacity ${agreed ? 'opacity-100' : 'opacity-0'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
          </div>
          <span className="text-xs text-foreground/90 font-medium select-none group-hover:text-foreground transition-colors">
            I have read and agree to the secure connection terms.
          </span>
        </label>

        {/* Actions */}
        <div className="flex gap-2.5 pt-0.5">
          <Button
            variant="outline"
            className="flex-1 h-9 text-xs"
            onClick={() => handleRespond(false)}
          >
            Decline
          </Button>
          <Button
            className="flex-1 h-9 text-xs"
            disabled={!agreed}
            onClick={() => handleRespond(true)}
          >
            Agree &amp; Bind
          </Button>
        </div>

      </div>
    </Modal>
  );
}
