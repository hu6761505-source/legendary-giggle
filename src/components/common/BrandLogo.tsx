import { useId } from 'react';

interface BrandLogoProps {
  className?: string;
}

/** 品牌矢量 Logo：48x48 网格，深石板蓝底 + 暖珊瑚红高柱 + 金色星标。 */
export function BrandLogo({ className = '' }: BrandLogoProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const bgId = `movieLogoBg-${uid}`;
  const coralId = `movieLogoCoral-${uid}`;
  const starId = `movieLogoStar-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      fill="none"
      className={`block shrink-0 ${className}`}
      role="img"
      aria-label="电影评分平均分 TOP 10 Logo"
    >
      <defs>
        <linearGradient id={bgId} x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
        <linearGradient id={coralId} x1="31.8" y1="13.5" x2="31.8" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fb7185" />
          <stop offset="100%" stopColor="#ef4444" />
        </linearGradient>
        <linearGradient id={starId} x1="16" y1="11" x2="16" y2="19.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde047" />
          <stop offset="100%" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="44" height="44" rx="12" fill={`url(#${bgId})`} />
      <rect
        x="2.5"
        y="2.5"
        width="43"
        height="43"
        rx="11.5"
        stroke="#ffffff"
        strokeOpacity="0.14"
        strokeWidth="1"
      />
      <g fill="#94a3b8" fillOpacity="0.34">
        <rect x="6" y="11" width="2.4" height="5" rx="1.2" />
        <rect x="6" y="21.5" width="2.4" height="5" rx="1.2" />
        <rect x="6" y="32" width="2.4" height="5" rx="1.2" />
        <rect x="39.6" y="11" width="2.4" height="5" rx="1.2" />
        <rect x="39.6" y="21.5" width="2.4" height="5" rx="1.2" />
        <rect x="39.6" y="32" width="2.4" height="5" rx="1.2" />
      </g>
      <polygon
        points="16,11.1 17.12,13.96 20.18,14.14 17.81,16.09 18.59,19.06 16,17.4 13.41,19.06 14.19,16.09 11.82,14.14 14.88,13.96"
        fill={`url(#${starId})`}
      />
      <rect x="13.9" y="26.5" width="4.6" height="10.5" rx="2" fill="#cbd5e1" fillOpacity="0.88" />
      <rect x="21.7" y="20.5" width="4.6" height="16.5" rx="2" fill="#f8fafc" />
      <rect x="29.5" y="13.5" width="4.6" height="23.5" rx="2" fill={`url(#${coralId})`} />
    </svg>
  );
}

export default BrandLogo;
