import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

// Guards the opaque plate that keeps the panel readable on a bright wallpaper.
// The browser check lives in test/ui-check/light.json; this file is what CI can
// still verify without a browser: the tokens, the wiring, and the flow's teeth.
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function surface() {
  const start = source.indexOf("    const SURFACE_ATTR = 'data-usage-surface';");
  const stop = source.indexOf('    function clonePricing(', start);
  assert.ok(start > 0 && stop > start, 'surface block not found in client.js');
  const appended = [];
  const document = {
    createElement: () => ({
      dataset: {},
      textContent: '',
      removed: false,
      remove() {
        this.removed = true;
      },
    }),
    head: { append: (node) => appended.push(node) },
  };
  const context = { document };
  vm.runInNewContext(`${source.slice(start, stop)}\nthis.api = { SURFACE_ATTR, SURFACE_CSS, installSurfaceStyle };`, context);
  return { ...context.api, appended };
}

test('surface tokens replace every translucent plate token with an opaque one', () => {
  const { SURFACE_CSS: css } = surface();
  // rgba()/transparent here would just reproduce the wallpaper-bleed bug.
  assert.doesNotMatch(css, /rgba?\(/);
  assert.doesNotMatch(css, /transparent/);
  // Every static palette reference needs its own literal fallback, or an older
  // host leaves the alias invalid and the panel stays transparent.
  for (const match of css.matchAll(/var\(--dsw-static-[a-z0-9-]+([^)]*)\)/g)) {
    assert.match(match[1], /^\s*,\s*#[0-9a-f]{6}$/i, `missing literal fallback: var(--dsw-static-${match[0].slice(20)}`);
  }
  for (const selector of ['--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2']) {
    assert.match(css, new RegExp(`${selector}:`));
  }
  // Tertiary is ~3.8:1 on an opaque light plate, so the plate bumps it.
  assert.match(css, /--dsw-alias-label-tertiary: var\(--dsw-alias-label-secondary\)/);
  assert.match(css, /\[data-usage-surface="panel"\] \{\s*background-color: var\(--dsw-alias-bg-base\)/);
});

test('dark theme override comes after the light defaults so it wins on equal specificity', () => {
  const { SURFACE_CSS: css } = surface();
  const light = css.indexOf('[data-usage-surface] {');
  const dark = css.indexOf(':is(body, html)[data-ds-dark-theme] [data-usage-surface]');
  const panel = css.indexOf('[data-usage-surface="panel"]');
  assert.ok(light >= 0, 'light block missing');
  assert.ok(dark > light, 'dark override must be declared after the light defaults');
  assert.ok(panel > dark, 'panel plate rule must stay last');
  // The dark alias values are the DSH dark palette, not the light ones.
  assert.match(css, /data-ds-dark-theme[^}]*--dsw-alias-bg-base: var\(--dsw-static-neutral-bluish-950, #151517\)/s);
});

test('installSurfaceStyle appends one scoped style element and disposes it', () => {
  const { installSurfaceStyle, appended } = surface();
  assert.equal(appended.length, 0);
  const dispose = installSurfaceStyle();
  assert.equal(appended.length, 1);
  const [style] = appended;
  assert.equal(style.dataset.usagePeakSurface, 'true');
  assert.match(style.textContent, /--dsw-alias-bg-base/);
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.equal(style.removed, true);
});

test('panel root, sidebar pill, and the effect hook all carry the surface attribute', () => {
  assert.match(source, /const rootProps = \{ 'data-usage-widget': '', \[SURFACE_ATTR\]: 'pill', title: '' \}/);
  assert.match(source, /\[SURFACE_ATTR\]: 'panel'/);
  assert.match(source, /ctx\.effect\(installSurfaceStyle, 'dsh-usage-peak: surface tokens'\)/);
  // The sidebar row itself is glass, so a transparent pill leaves the label on
  // the wallpaper; it has to paint its own plate.
  assert.match(source, /walletAlert \? `color-mix\(in srgb, \$\{walletTone\} 14%, \$\{C\.layer1\}\)` : C\.layer1/);
});

test('light flow keeps its teeth: opaque plate, 4.5:1 anchors, and an A/B control', () => {
  const flow = JSON.parse(fs.readFileSync(new URL('./ui-check/light.json', import.meta.url), 'utf8'));
  const fn = flow.steps
    .map((step) => (typeof step.evaluate === 'string' ? step.evaluate : step.evaluate?.fn))
    .filter(Boolean)
    .join('\n');
  assert.match(fn, /data-usage-surface/);
  assert.match(fn, /4\.5/);
  assert.match(fn, /color\\?\(srgb/);
  assert.match(fn, /removeAttribute\('data-usage-surface'\)/, 'A/B control must strip the plate');
  assert.match(fn, /balance pill/);
  assert.ok(flow.steps.some((step) => step.screenshot), 'flow must keep a screenshot step');
});
