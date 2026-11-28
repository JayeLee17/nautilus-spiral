import js from "@eslint/js";

const CORE_RESTRICTED_GLOBALS = [
  { name: "window", message: "src/core must remain host-agnostic (no browser DOM globals)." },
  { name: "document", message: "src/core must remain host-agnostic (no browser DOM globals)." },
  { name: "navigator", message: "src/core must remain host-agnostic." },
  { name: "localStorage", message: "src/core must remain host-agnostic." },
  { name: "sessionStorage", message: "src/core must remain host-agnostic." },
  { name: "require", message: "src/core must have zero CommonJS/Node imports." },
  { name: "process", message: "src/core must have zero Node globals." },
  { name: "Buffer", message: "src/core must have zero Node globals." },
  { name: "global", message: "src/core must have zero Node globals." },
  { name: "globalThis", message: "Avoid host ambient state inside src/core." },
  { name: "HTMLElement", message: "src/core must not depend on DOM classes." },
  { name: "SVGElement", message: "src/core must not depend on DOM classes." },
  { name: "Audio", message: "Audio playback belongs in host/UI layers, not src/core." },
  { name: "AudioContext", message: "Audio synthesis belongs in host/UI layers, not src/core." },
  { name: "fetch", message: "Network calls belong in host layers, not src/core." },
  { name: "Notice", message: "Obsidian Notice belongs in host/UI layers, not src/core." },
];

const CORE_RESTRICTED_IMPORTS = {
  paths: [
    { name: "obsidian", message: "src/core cannot import obsidian." },
    { name: "electron", message: "src/core cannot import electron." },
    { name: "fs", message: "src/core cannot import Node built-ins." },
    { name: "fs/promises", message: "src/core cannot import Node built-ins." },
    { name: "path", message: "src/core cannot import Node built-ins." },
    { name: "os", message: "src/core cannot import Node built-ins." },
    { name: "child_process", message: "src/core cannot import Node built-ins." },
    { name: "crypto", message: "src/core cannot import Node built-ins." },
    { name: "http", message: "src/core cannot import Node built-ins." },
    { name: "https", message: "src/core cannot import Node built-ins." },
    { name: "zlib", message: "src/core cannot import Node built-ins." },
  ],
  patterns: [
    { group: ["node:*"], message: "src/core cannot import Node built-ins." },
    { group: ["@codemirror/*"], message: "src/core cannot import CodeMirror." },
    { group: ["**/host/**", "**/ui/**", "**/editor/**", "**/plugin/**", "**/local/**", "**/storage/**"], message: "src/core can only depend on src/core, src/protocol, and src/i18n." },
  ],
};

const NON_HOST_NODE_RESTRICTIONS = [
  "fs",
  "fs/promises",
  "path",
  "os",
  "child_process",
  "crypto",
  "http",
  "https",
  "zlib",
  "electron",
];

const BROWSER_UI_GLOBALS = {
  window: "readonly",
  document: "readonly",
  navigator: "readonly",
  localStorage: "readonly",
  HTMLElement: "readonly",
  SVGElement: "readonly",
  Element: "readonly",
  Node: "readonly",
  NodeFilter: "readonly",
  DOMPoint: "readonly",
  Notification: "readonly",
  performance: "readonly",
  MouseEvent: "readonly",
  KeyboardEvent: "readonly",
  Event: "readonly",
  CustomEvent: "readonly",
  ResizeObserver: "readonly",
  MutationObserver: "readonly",
  AbortController: "readonly",
  requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly",
  getComputedStyle: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  setInterval: "readonly",
  clearInterval: "readonly",
  Audio: "readonly",
  AudioContext: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  Blob: "readonly",
  Image: "readonly",
  XMLSerializer: "readonly",
  DOMParser: "readonly",
  console: "readonly",
  fetch: "readonly",
  Intl: "readonly",
  crypto: "readonly",
  TextEncoder: "readonly",
  TextDecoder: "readonly",
  createEl: "readonly",
  createDiv: "readonly",
  createSpan: "readonly",
  activeDocument: "readonly",
  activeWindow: "readonly",
};

const NODE_GLOBALS = {
  require: "readonly",
  process: "readonly",
  Buffer: "readonly",
  console: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  setInterval: "readonly",
  clearInterval: "readonly",
  URL: "readonly",
  fetch: "readonly",
  TextEncoder: "readonly",
  TextDecoder: "readonly",
};

export default [
  {
    ignores: [
      "node_modules/**",
      ".build/**",
      "main.js",
      "styles.css",
      "widgets/**",
      "assets/**",
      "test/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {},
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
      "no-var": "error",
      "prefer-const": ["error", { destructuring: "all" }],
      "eqeqeq": ["error", "always", { null: "ignore" }],
    },
  },
  // 1. Core & i18n & protocol: strict zero-host isolation
  {
    files: ["src/core/**/*.js", "src/i18n/**/*.js", "src/protocol/**/*.js"],
    languageOptions: {
      globals: {
        Intl: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        structuredClone: "readonly",
      },
    },
    rules: {
      "no-restricted-globals": ["error", ...CORE_RESTRICTED_GLOBALS],
      "no-restricted-imports": ["error", CORE_RESTRICTED_IMPORTS],
    },
  },
  // 2. Non-host browser/Obsidian modules: browser + Obsidian DOM globals, NO raw Node require/fs/child_process
  {
    files: [
      "src/ui/**/*.js",
      "src/editor/**/*.js",
      "src/plugin/**/*.js",
      "src/storage/**/*.js",
      "src/local/**/*.js",
      "src/entry-*.js",
    ],
    languageOptions: {
      globals: BROWSER_UI_GLOBALS,
    },
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "require", message: "Route Node/host capabilities through src/host instead of bare require()." },
        { name: "process", message: "Route OS/process detection through src/host instead of bare process." },
        { name: "Buffer", message: "Route Node binary helpers through src/host instead of bare Buffer." },
      ],
      "no-restricted-imports": ["error", {
        paths: NON_HOST_NODE_RESTRICTIONS.map((name) => ({
          name,
          message: "Use src/host HostAdapter instead of importing Node/Electron modules outside src/host.",
        })),
        patterns: [
          { group: ["node:*"], message: "Use src/host instead of node:* imports." },
        ],
      }],
    },
  },
  // 3. Public-leak barrier: only entry-local.js and src/local/ may import src/local/
  {
    files: [
      "src/core/**/*.js",
      "src/i18n/**/*.js",
      "src/protocol/**/*.js",
      "src/host/**/*.js",
      "src/storage/**/*.js",
      "src/editor/**/*.js",
      "src/ui/**/*.js",
      "src/plugin/**/*.js",
      "src/entry-public.js",
    ],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["**/local/**", "**/local"], message: "Public modules cannot import src/local/. Register hooks from src/entry-local.js instead." },
        ],
      }],
    },
  },
  // 4. Host layer: allowed Node / Electron / browser bridge access
  {
    files: ["src/host/**/*.js"],
    languageOptions: {
      globals: {
        ...BROWSER_UI_GLOBALS,
        ...NODE_GLOBALS,
      },
    },
  },
  // 5. Build and utility scripts
  {
    files: ["esbuild.config.mjs", "eslint.config.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      globals: NODE_GLOBALS,
    },
  },
];
