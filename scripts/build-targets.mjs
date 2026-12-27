import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const requested = process.argv.slice(2);
const targets = requested.length > 0 ? requested : ['chrome', 'firefox'];

for (const target of targets) {
  if (target !== 'chrome' && target !== 'firefox') {
    throw new Error(`Unknown target "${target}". Expected "chrome" or "firefox".`);
  }

  console.log(`\nBuilding target: ${target}...`);
  process.env.BROWSER_TARGET = target;
  await build({
    root,
    configFile: path.join(root, 'vite.config.ts'),
  });

  const outDir = path.join(root, 'dist', target);
  const manifestPath = path.join(outDir, 'manifest.json');
  validateBundle(target, outDir, manifestPath);
}

function assertExists(outDir, relPath, label) {
  const full = path.join(outDir, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`[${label}] Missing referenced file: ${relPath} (expected at ${full})`);
  }
}

function validateHtml(target, outDir, htmlName) {
  const htmlPath = path.join(outDir, htmlName);
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
    throw new Error(`[${target}] Inline <script> detected in ${htmlName}`);
  }
  const srcMatches = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)];
  for (const m of srcMatches) {
    const ref = m[1];
    if (/^https?:\/\//i.test(ref)) continue;
    if (ref.startsWith('/')) {
      throw new Error(`[${target}] Absolute root path "${ref}" in ${htmlName} — use relative ./ paths`);
    }
    assertExists(outDir, ref.replace(/^\.\//, ''), target);
  }
}

function validateEsImports(target, outDir, jsRelPath) {
  const full = path.join(outDir, jsRelPath);
  const code = fs.readFileSync(full, 'utf8');
  const importMatches = [...code.matchAll(/\bfrom\s*["'](\.[^"']+)["']/g)];
  for (const m of importMatches) {
    const resolved = path.relative(outDir, path.resolve(path.dirname(full), m[1]));
    assertExists(outDir, resolved, `${target} import in ${jsRelPath}`);
  }
}

function validateBundle(target, outDir, manifestPath) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);

  if (manifest.manifest_version !== 3) {
    throw new Error(`[${target}] Expected manifest_version 3, got ${manifest.manifest_version}`);
  }

  for (const iconPath of Object.values(manifest.icons ?? {})) {
    assertExists(outDir, iconPath, target);
  }
  for (const iconPath of Object.values(manifest.action?.default_icon ?? {})) {
    assertExists(outDir, iconPath, target);
  }

  const csp = manifest.content_security_policy?.extension_pages;
  if (typeof csp !== 'string' || !csp.includes("script-src 'self'")) {
    throw new Error(`[${target}] Missing strict extension_pages CSP`);
  }

  if (manifest.devtools_page) {
    assertExists(outDir, manifest.devtools_page, target);
    validateHtml(target, outDir, manifest.devtools_page);
    validateHtml(target, outDir, 'devtools-panel.html');
  }

  if (target === 'chrome') {
    if ('browser_specific_settings' in manifest) throw new Error('[chrome] Unexpected browser_specific_settings');
    if ('sidebar_action' in manifest) throw new Error('[chrome] Unexpected sidebar_action');
    if (!manifest.background?.service_worker) throw new Error('[chrome] Missing background.service_worker');
    if ('scripts' in manifest.background) throw new Error('[chrome] Unexpected background.scripts');
    assertExists(outDir, manifest.background.service_worker, target);
    validateEsImports(target, outDir, manifest.background.service_worker);
    assertExists(outDir, manifest.side_panel?.default_path, target);
    validateHtml(target, outDir, manifest.side_panel.default_path);
  }

  if (target === 'firefox') {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (!gecko?.id) throw new Error('[firefox] Missing browser_specific_settings.gecko.id');
    if (!gecko?.strict_min_version) throw new Error('[firefox] Missing browser_specific_settings.gecko.strict_min_version');
    if (!Array.isArray(gecko?.data_collection_permissions?.required)) {
      throw new Error('[firefox] Missing browser_specific_settings.gecko.data_collection_permissions.required');
    }
    if ((manifest.permissions ?? []).includes('sidePanel')) throw new Error('[firefox] Invalid permission: sidePanel');
    if ('side_panel' in manifest) throw new Error('[firefox] Unexpected key: side_panel');
    if (!Array.isArray(manifest.background?.scripts) || manifest.background.scripts.length === 0) {
      throw new Error('[firefox] Missing background.scripts');
    }
    if ('service_worker' in manifest.background) throw new Error('[firefox] Unexpected key: background.service_worker');
    for (const s of manifest.background.scripts) {
      assertExists(outDir, s, target);
      validateEsImports(target, outDir, s);
    }
    assertExists(outDir, manifest.sidebar_action?.default_panel, target);
    validateHtml(target, outDir, manifest.sidebar_action.default_panel);
    for (const iconPath of Object.values(manifest.sidebar_action?.default_icon ?? {})) {
      assertExists(outDir, iconPath, target);
    }
  }

  console.log(`✓ Validated dist/${target}/manifest.json, HTML refs, CSP, and background imports.`);
}
