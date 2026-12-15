/**
 * What the tests that draw this app's pages share: the real components and
 * the real locale files, drawn by React itself on the server, with the
 * project's language pinned by the test.
 *
 * The `.tsx` and `.jsx` files are turned into plain JavaScript here with
 * Next's own compiler, as `tests/chart.test.mjs` does. Importing this file
 * sets that up, so a test imports it first and then loads the app's own files
 * with `await import(...)`.
 *
 * The first page takes the project's language (`getLocale()`), which Tellop
 * may set to Turkish on a person's Mac. So a test never reads the one in
 * `lib/i18n/language.json`: it is English here unless {@link inLanguage} says
 * otherwise.
 *
 * Nothing here reaches the network or writes a file.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

import { captureConsole, installFakeNetwork } from '../stellar/fake-network.mjs';

const require = createRequire(import.meta.url);
const root = new URL('../../../', import.meta.url);
const swc = require('next/dist/build/swc/index.js');
await swc.loadBindings();

/** The project's language as `lib/i18n/index.js` reads it, in this file only: English unless `inLanguage` says otherwise. */
const PINNED_LANGUAGE = `data:text/javascript,${encodeURIComponent(
  `export { readWords } from ${JSON.stringify(new URL('../../../lib/i18n/language.node.js', import.meta.url).href)};
   export function readLanguage() { return JSON.stringify({ language: globalThis.sharedTreasuryTestLanguage ?? 'en' }); }`,
)}`;

/** Runs `work` with the project's language pinned to `locale`. */
export async function inLanguage(locale, work) {
  globalThis.sharedTreasuryTestLanguage = locale;
  try {
    return await work();
  } finally {
    delete globalThis.sharedTreasuryTestLanguage;
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '#project-language') return { url: PINNED_LANGUAGE, shortCircuit: true };
    // `@/` is the app's own folder; the kit's pieces are `.jsx`, its plain modules `.js`.
    if (specifier.startsWith('@/')) {
      for (const ending of ['.jsx', '.js', '/index.js']) {
        const candidate = new URL(`${specifier.slice(2)}${ending}`, root);
        if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const typed = url.endsWith('.tsx');
    if (!typed && !url.endsWith('.jsx')) return nextLoad(url, context);
    const { code } = swc.transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
      filename: fileURLToPath(url),
      jsc: {
        parser: typed ? { syntax: 'typescript', tsx: true } : { syntax: 'ecmascript', jsx: true },
        transform: { react: { runtime: 'automatic' } },
        target: 'es2022',
      },
      module: { type: 'es6' },
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const { renderToString } = await import('react-dom/server');
const { MESSAGES } = await import('../../../lib/i18n/index.js');

/** Draws `element` with the network and the console watched: neither may be touched. */
export function draw(element) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  try {
    return renderToString(element);
  } finally {
    quiet.restore();
    network.restore();
    assert.deepEqual(quiet.seen, [], 'something was written to the console');
    assert.deepEqual(network.requests, [], 'the network was asked something');
  }
}

/** HTML with its tags and entities taken out, for looking for words. */
export function text(html) {
  return html
    .replace(/<!--.*?-->/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

/** Whether the page says `words`, however its lines are broken into elements. */
export function says(html, words) {
  return text(html).includes(words.replace(/\s+/g, ' '));
}

/** Message keys that reached the page as they are, because no word was found for them. */
export function bareKeys(html) {
  return Object.keys(MESSAGES.en).filter((key) => html.includes(key));
}

/** Every `<button>`, `<input>`, `<select>` and `<textarea>` that is not the kit's (the kit's carry `data-slot`). */
export function plainControls(html) {
  return [...html.matchAll(/<(?:button|input|select|textarea)\b[^>]*>/g)].map((match) => match[0]).filter((tag) => !/data-slot=/.test(tag));
}

/**
 * Every tag that carries a `style` of its own. Two tags of the kit's bar are
 * left out: its indicator, whose width the bar sets itself, and the hidden
 * label it speaks through.
 */
export function handWrittenStyles(html) {
  return [...html.matchAll(/<[^>]*\sstyle="[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => !tag.includes('data-slot="progress-indicator"') && !tag.startsWith('<span role="presentation"'));
}

/** What every drawn page is held to, whatever it shows. */
export function assertCleanPage(html, label) {
  assert.deepEqual(bareKeys(html), [], `${label}: a bare message key reached the page`);
  assert.deepEqual(plainControls(html), [], `${label}: a control is not a kit piece`);
  assert.ok(!html.includes('stellar.expert'), `${label}: a Stellar Expert link is drawn on a first paint`);
  assert.deepEqual(handWrittenStyles(html), [], `${label}: a size or colour was written by hand`);
}
