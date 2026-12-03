// The themes this plugin contributes to Rune, as `ThemeSeeds`.
//
// Rune builds a theme from nine seeds, not from the ~40 CSS variables the Electron half
// (../../src/palettes.ts) uses. Each palette here is one theme with a dark and a light
// variant; the seeds are read off that palette's key colours:
//
//   neutral      bg         the surface the scales are built around
//   primary      heading    the palette's signature accent
//   success      ok
//   warning      warn
//   error        err
//   info         info
//   interactive  link
//   diffAdd      addText    the colour of added code
//   diffDelete   remText    the colour of removed code
//
// Kept to a curated twelve with distinct looks; the full set stays in the Electron half.

/**
 * @typedef {object} Seeds
 * @property {string} neutral
 * @property {string} primary
 * @property {string} success
 * @property {string} warning
 * @property {string} error
 * @property {string} info
 * @property {string} interactive
 * @property {string} diffAdd
 * @property {string} diffDelete
 */

/**
 * @typedef {object} Palette
 * @property {string} id Its id within this plugin: listed in Settings › Appearance as `jakedowns-themes:<id>`.
 * @property {string} name The name the theme list shows.
 * @property {Seeds} dark
 * @property {Seeds} light
 */

/** @type {Palette[]} */
const palettes = [
    {
        id: "catppuccin",
        name: "Catppuccin",
        dark: {
            neutral: "#1e1e2e",
            primary: "#cba6f7",
            success: "#a6e3a1",
            warning: "#f9e2af",
            error: "#f38ba8",
            info: "#94e2d5",
            interactive: "#89b4fa",
            diffAdd: "#a6e3a1",
            diffDelete: "#f38ba8",
        },
        light: {
            neutral: "#eff1f5",
            primary: "#8839ef",
            success: "#40a02b",
            warning: "#df8e1d",
            error: "#d20f39",
            info: "#179299",
            interactive: "#1e66f5",
            diffAdd: "#40a02b",
            diffDelete: "#d20f39",
        },
    },
    {
        id: "dracula",
        name: "Dracula",
        dark: {
            neutral: "#282a36",
            primary: "#bd93f9",
            success: "#50fa7b",
            warning: "#f1fa8c",
            error: "#ff5555",
            info: "#ffb86c",
            interactive: "#8be9fd",
            diffAdd: "#50fa7b",
            diffDelete: "#ff5555",
        },
        light: {
            neutral: "#f8f8f2",
            primary: "#bd93f9",
            success: "#50fa7b",
            warning: "#f1fa8c",
            error: "#ff5555",
            info: "#ffb86c",
            interactive: "#8be9fd",
            diffAdd: "#50fa7b",
            diffDelete: "#ff5555",
        },
    },
    {
        id: "everforest",
        name: "Everforest",
        dark: {
            neutral: "#2d353b",
            primary: "#d699b6",
            success: "#a7c080",
            warning: "#e69875",
            error: "#e67e80",
            info: "#83c092",
            interactive: "#a7c080",
            diffAdd: "#4fd6be",
            diffDelete: "#c53b53",
        },
        light: {
            neutral: "#fdf6e3",
            primary: "#df69ba",
            success: "#8da101",
            warning: "#f57d26",
            error: "#f85552",
            info: "#35a77c",
            interactive: "#8da101",
            diffAdd: "#1e725c",
            diffDelete: "#c53b53",
        },
    },
    {
        id: "flexoki",
        name: "Flexoki",
        dark: {
            neutral: "#100f0f",
            primary: "#8b7ec8",
            success: "#879a39",
            warning: "#da702c",
            error: "#d14d41",
            info: "#3aa99f",
            interactive: "#4385be",
            diffAdd: "#879a39",
            diffDelete: "#d14d41",
        },
        light: {
            neutral: "#fffcf0",
            primary: "#5e409d",
            success: "#66800b",
            warning: "#bc5215",
            error: "#af3029",
            info: "#24837b",
            interactive: "#205ea6",
            diffAdd: "#66800b",
            diffDelete: "#af3029",
        },
    },
    {
        id: "gruvbox",
        name: "Gruvbox",
        dark: {
            neutral: "#282828",
            primary: "#83a598",
            success: "#b8bb26",
            warning: "#fe8019",
            error: "#fb4934",
            info: "#fabd2f",
            interactive: "#8ec07c",
            diffAdd: "#98971a",
            diffDelete: "#cc241d",
        },
        light: {
            neutral: "#fbf1c7",
            primary: "#076678",
            success: "#79740e",
            warning: "#af3a03",
            error: "#9d0006",
            info: "#b57614",
            interactive: "#427b58",
            diffAdd: "#79740e",
            diffDelete: "#9d0006",
        },
    },
    {
        id: "kanagawa",
        name: "Kanagawa",
        dark: {
            neutral: "#1f1f28",
            primary: "#957fb8",
            success: "#98bb6c",
            warning: "#d7a657",
            error: "#e82424",
            info: "#76946a",
            interactive: "#7e9cd8",
            diffAdd: "#98bb6c",
            diffDelete: "#e82424",
        },
        light: {
            neutral: "#f2e9de",
            primary: "#957fb8",
            success: "#98bb6c",
            warning: "#d7a657",
            error: "#e82424",
            info: "#76946a",
            interactive: "#2d4f67",
            diffAdd: "#98bb6c",
            diffDelete: "#e82424",
        },
    },
    {
        id: "nord",
        name: "Nord",
        dark: {
            neutral: "#2e3440",
            primary: "#88c0d0",
            success: "#a3be8c",
            warning: "#d08770",
            error: "#bf616a",
            info: "#88c0d0",
            interactive: "#81a1c1",
            diffAdd: "#a3be8c",
            diffDelete: "#bf616a",
        },
        light: {
            neutral: "#eceff4",
            primary: "#5e81ac",
            success: "#a3be8c",
            warning: "#d08770",
            error: "#bf616a",
            info: "#5e81ac",
            interactive: "#81a1c1",
            diffAdd: "#a3be8c",
            diffDelete: "#bf616a",
        },
    },
    {
        id: "opencode",
        name: "OpenCode",
        dark: {
            neutral: "#080808",
            primary: "#9d7cd8",
            success: "#9ee77a",
            warning: "#f5a742",
            error: "#ef6c6c",
            info: "#7699fe",
            interactive: "#fab283",
            diffAdd: "#4fd6be",
            diffDelete: "#c53b53",
        },
        light: {
            neutral: "#ffffff",
            primary: "#d68c27",
            success: "#62ec62",
            warning: "#d68c27",
            error: "#ec6262",
            info: "#6c8ffe",
            interactive: "#3b7dd8",
            diffAdd: "#1e725c",
            diffDelete: "#c53b53",
        },
    },
    {
        id: "rosepine",
        name: "Rosé Pine",
        dark: {
            neutral: "#191724",
            primary: "#c4a7e7",
            success: "#31748f",
            warning: "#f6c177",
            error: "#eb6f92",
            info: "#9ccfd8",
            interactive: "#9ccfd8",
            diffAdd: "#31748f",
            diffDelete: "#eb6f92",
        },
        light: {
            neutral: "#faf4ed",
            primary: "#907aa9",
            success: "#286983",
            warning: "#ea9d34",
            error: "#b4637a",
            info: "#56949f",
            interactive: "#31748f",
            diffAdd: "#286983",
            diffDelete: "#b4637a",
        },
    },
    {
        id: "solarized",
        name: "Solarized",
        dark: {
            neutral: "#002b36",
            primary: "#268bd2",
            success: "#859900",
            warning: "#b58900",
            error: "#dc322f",
            info: "#cb4b16",
            interactive: "#2aa198",
            diffAdd: "#859900",
            diffDelete: "#dc322f",
        },
        light: {
            neutral: "#fdf6e3",
            primary: "#268bd2",
            success: "#859900",
            warning: "#b58900",
            error: "#dc322f",
            info: "#cb4b16",
            interactive: "#2aa198",
            diffAdd: "#859900",
            diffDelete: "#dc322f",
        },
    },
    {
        id: "synthwave84",
        name: "Synthwave '84",
        dark: {
            neutral: "#262335",
            primary: "#ff7edb",
            success: "#72f1b8",
            warning: "#fede5d",
            error: "#fe4450",
            info: "#ff8b39",
            interactive: "#36f9f6",
            diffAdd: "#72f1b8",
            diffDelete: "#fe4450",
        },
        light: {
            neutral: "#fafafa",
            primary: "#e91e63",
            success: "#4caf50",
            warning: "#ff9800",
            error: "#f44336",
            info: "#ff5722",
            interactive: "#00bcd4",
            diffAdd: "#4caf50",
            diffDelete: "#f44336",
        },
    },
    {
        id: "tokyonight",
        name: "Tokyo Night",
        dark: {
            neutral: "#1a1b26",
            primary: "#c099ff",
            success: "#c3e88d",
            warning: "#ff966c",
            error: "#ff757f",
            info: "#82aaff",
            interactive: "#82aaff",
            diffAdd: "#4fd6be",
            diffDelete: "#c53b53",
        },
        light: {
            neutral: "#e1e2e7",
            primary: "#9854f1",
            success: "#587539",
            warning: "#b15c00",
            error: "#f52a65",
            info: "#2e7de9",
            interactive: "#2e7de9",
            diffAdd: "#1e725c",
            diffDelete: "#c53b53",
        },
    },
];

module.exports = palettes;
