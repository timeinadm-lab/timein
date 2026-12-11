/** @type {import('tailwindcss').Config} */

// Visual "Cartão de ponto" (repaginação de 12/2026, ver DESIGN.md).
// A semana é lida como um cartão de ponto: fundo papel, verde da marca no menu
// e nas ações, vermelho só para atrasado, âmbar só para "precisa de atenção",
// violeta só para fatos registrados (valores e datas).
// As paletas padrão do Tailwind foram trocadas pelas do sistema: as telas que
// ainda usam `gray`, `green`, `blue`… herdam o visual novo sem reescrever cada classe.

// Neutros levemente esverdeados (texto e linhas). 400 em diante passa 4,5:1 no branco.
const ink = {
  50: '#F7F8F5', 100: '#ECEEE9', 200: '#DDE0D9', 300: '#C5CBC3', 400: '#6E7873',
  500: '#5C6662', 600: '#4A5450', 700: '#36403C', 800: '#262F2C', 900: '#1C2422',
}
// Verde da marca TIN (logo #167747), do claro ao "verde-tinta" do menu
const shell = {
  50: '#EEF5F1', 100: '#DCEBE3', 200: '#BBD8C8', 300: '#8DBDA3', 400: '#4F9873',
  500: '#2A7D55', 600: '#1C6A46', 700: '#16573A', 800: '#11442E', 900: '#0C3323',
}
const late = {
  50: '#FBECEA', 100: '#F7DAD6', 200: '#EFB8B1', 300: '#E38E84', 400: '#D6655A',
  500: '#D24A40', 600: '#C8372D', 700: '#A82C23', 800: '#86231C', 900: '#641A15',
}
const amber = {
  50: '#FBF5E3', 100: '#F6E9C4', 200: '#EFD68E', 300: '#E8C463', 400: '#E2B23A',
  500: '#D29E22', 600: '#A87C14', 700: '#7A5C0F', 800: '#5A450D', 900: '#47370A',
}
const clay = {
  50: '#FCF0E8', 100: '#F8DFCC', 200: '#F0C09E', 300: '#E59B6C', 400: '#DC8350',
  500: '#D9733A', 600: '#B85D2A', 700: '#934A20', 800: '#6F3818', 900: '#4E2711',
}
const violet = {
  50: '#F1EDF9', 100: '#E3DBF3', 200: '#C9B9E8', 300: '#A993D9', 400: '#8A6ECB',
  500: '#7A5FC8', 600: '#5B3FB0', 700: '#4A3391', 800: '#3A2873', 900: '#2A1D54',
}
const slate = {
  50: '#EEF2F8', 100: '#DCE4F1', 200: '#BCCBE3', 300: '#93A9CF', 400: '#6B87BA',
  500: '#4F6DA3', 600: '#3D5A8C', 700: '#2F4870', 800: '#243856', 900: '#1A293F',
}

export default {
  content: ['./index.html', './portal.html', './office-demo.html', './portal-demo.html', './src/**/*.{js,ts,jsx,tsx}'],
  // Classes de situação montadas por código (`pill-${tom}`): sem isto o
  // Tailwind não as encontra e apaga do CSS final.
  safelist: ['late', 'attention', 'today', 'done', 'muted', 'info'].flatMap(t => [
    `pill-${t}`, `fact-${t}`, `dot-${t}`, `row-${t}`,
  ]),
  theme: {
    extend: {
      colors: {
        ink,
        gray: ink,
        slate: ink,
        zinc: ink,
        neutral: ink,
        stone: ink,
        primary: shell,
        green: shell,
        emerald: shell,
        teal: shell,
        lime: shell,
        red: late,
        rose: late,
        amber,
        yellow: amber,
        orange: clay,
        pink: clay,
        purple: violet,
        violet,
        fuchsia: violet,
        indigo: slate,
        blue: slate,
        sky: slate,
        cyan: slate,
        // Papéis do sistema (DESIGN.md)
        ground: '#F3F4F1',
        line: { DEFAULT: '#DDE0D9', soft: '#ECEEE9', strong: '#BFD0C5' },
        stamp: '#5B3FB0',
      },
      fontFamily: {
        sans: ['Archivo', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['Archivo', 'system-ui', '-apple-system', 'sans-serif'],
        // A serifa saiu em 19/11/2026; a classe continua nos arquivos e cai na fonte da interface
        serif: ['Archivo', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"Azeret Mono"', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        // Elevação é borda; sombra só no que flutua (menu do celular, janelas, listas abertas)
        soft: 'none',
        card: 'none',
        sm: '0 1px 2px rgba(28,36,34,0.06)',
        md: '0 2px 6px rgba(28,36,34,0.08)',
        lift: '0 8px 24px rgba(16,32,29,0.14), 0 2px 6px rgba(16,32,29,0.08)',
        glow: 'none',
      },
      borderRadius: {
        // Controles 8px, cartões 12px
        xl: '0.75rem',
        '2xl': '0.75rem',
        '3xl': '0.875rem',
      },
      keyframes: {
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'sobe': {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.18s ease-out',
        'sobe': 'sobe 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
      },
    },
  },
  plugins: [],
}
