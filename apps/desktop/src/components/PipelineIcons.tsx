import type { SVGProps } from 'react';

/**
 * Flocky Nest pipeline icons — P1 Background removal, P2 Upscale.
 * 16px variants only (job-history table cells); paths copied verbatim from the
 * flocky-web monoline system (src/components/chat/PipelineIcons.tsx, brand kit
 * v1 icons kept unchanged per kit v2). 16px grid, 2px stroke, round
 * caps/joins, currentColor — do not scale the 24px files down instead.
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

export function PipelineBgRemovalIconSmall({ size, ...props }: IconProps) {
  return (
    <svg
      width={size ?? 16}
      height={size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Background removal pipeline"
      {...props}
    >
      <path
        d="M14 8V13a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13V4.5A1.5 1.5 0 0 1 3.5 3H9"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      />
      <path
        d="M10 1.5h1.5A2.5 2.5 0 0 1 14 4v1.5L10 1.5Z"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      />
      <path
        d="M7 7.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
  );
}

export function PipelineUpscaleIconSmall({ size, ...props }: IconProps) {
  return (
    <svg
      width={size ?? 16}
      height={size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Upscale pipeline"
      {...props}
    >
      <rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="2" />
      <rect x="4.5" y="9" width="3.5" height="3.5" rx="0.8" fill="currentColor" />
      <path d="M9.5 6.5L12 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.8 4H12V6.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
