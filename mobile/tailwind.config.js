/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./App.tsx', './src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        ink: { 950: '#0A0C10', 900: '#11151D', 800: '#171C26', 700: '#242C3A' },
        mint: { 300: '#7FF0C8', 400: '#59E0B0', 500: '#34C795' },
        fog: { 100: '#F2F5F9', 300: '#C3CBD8', 400: '#8A94A6', 500: '#626C7D' },
        amber: { 400: '#F2C14E' },
        rose: { 400: '#F26D6D' },
      },
      fontFamily: {
        mono: ['monospace'],
      },
    },
  },
  plugins: [],
};
