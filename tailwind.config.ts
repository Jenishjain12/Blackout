import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        obsidian: '#09090B',
        graphite: '#111114',
        carbon: '#18181B',
        hairline: '#27272A',
        'hairline-active': '#3F3F46',
        ink: '#F4F4F5',
        titanium: '#A1A1AA',
        muted: '#71717A',
        crimson: {
          DEFAULT: '#DC2626',
          bright: '#EF4444',
          dim: '#7F1D1D',
        },
        amber: {
          signal: '#D97706',
          bright: '#F59E0B',
          dim: '#78350F',
        },
        emerald: {
          signal: '#10B981',
          bright: '#34D399',
          dim: '#064E3B',
        },
      },
      fontFamily: {
        sans: ['var(--font-space-grotesk)', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      animation: {
        'pulse-slow': 'pulse 2.8s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'ripple': 'ripple 2.4s ease-out infinite',
        'ticker-in': 'tickerIn 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
      },
      keyframes: {
        ripple: {
          '0%': { transform: 'scale(0.8)', opacity: '0.85' },
          '100%': { transform: 'scale(2.8)', opacity: '0' },
        },
        tickerIn: {
          '0%': { transform: 'translateY(-8px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
      },
    },
  },
  plugins: [],
};

export default config;
