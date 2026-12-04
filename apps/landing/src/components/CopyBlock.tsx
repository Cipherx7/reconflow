import { useState } from 'react';

export interface CopyBlockProps {
  readonly label: string;
  readonly code: string;
  readonly copyLabel?: string;
}

export function CopyBlock({ label, code, copyLabel = 'Copy' }: CopyBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="copy-block">
      <div className="copy-block-head">
        <span>{label}</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={handleCopy}
          aria-live="polite"
          aria-label={copied ? `${label} copied` : `${copyLabel} ${label}`}
        >
          {copied ? 'Copied' : copyLabel}
        </button>
      </div>
      <pre className="copy-block-pre" tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
