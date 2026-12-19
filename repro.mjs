// Clones microsoft/playwright's main, builds it, installs the Firefox and WebKit it pins, and in each, launched headless
// with a page at deviceScaleFactor 1, reads the computed font size of the six CSS system fonts. Beside them it prints
// the heights Windows' SystemParametersInfo gives for the same fonts to a DPI-unaware thread (the 96-DPI sizes) and to
// a per-monitor DPI aware (v2) thread. Exits 1 while WebKit computes a system font at the per-monitor aware height
// where it differs from the 96-DPI one, 0 once WebKit computes every system font at its 96-DPI size, and 2 on anything
// else, a display scale of 100 % among them, where the two heights agree and the run cannot tell.
//   node repro.mjs                                    clones and builds main
//   PLAYWRIGHT_DIR=<checkout> node repro.mjs          uses a checkout built with `npm ci && npm run build`
// The verdict depends on the host's display scale and on PLAYWRIGHT_DIR, the checkout it runs; the run sets TEMP, TMP
// and TMPDIR to its own temporary folder for every child it starts, the browsers among them, and removes the folder.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const work = mkdtempSync(join(resolve(tmpdir()), 'playwright-system-font-dpi-'));
process.env.TEMP = work;
process.env.TMP = work;
process.env.TMPDIR = work;

/** @type {Set<{ close(): Promise<void> }>} */
const openBrowsers = new Set();

/** @param {number} code @param {string} summary @returns {never} */
function finish(code, summary) {
  console.log(`summary: ${summary}`);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  process.exit(code);
}

/** @param {string} summary */
async function stop(summary) {
  const closing = [...openBrowsers].map((browser) => browser.close().catch(() => undefined));
  await Promise.race([Promise.all(closing), new Promise((done) => setTimeout(done, 10_000))]);
  finish(2, summary);
}

process.on('uncaughtException', (error) => void stop(`the run threw: ${String(error).split('\n')[0]}`));
process.on('unhandledRejection', (error) => void stop(`the run threw: ${String(error).split('\n')[0]}`));
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGBREAK'])) {
  process.on(signal, () => void stop(`the run was stopped by ${signal}`));
}
setTimeout(() => void stop('the run did not end within 30 minutes'), 30 * 60_000).unref();

/** @param {string} step @param {string} command @param {string[]} args @param {string} [cwd] @param {number} [minutes] */
function run(step, command, args, cwd, minutes = 10) {
  // npm is a .cmd script on Windows, which only cmd.exe starts; every argument here is a fixed word.
  const windowsScript = process.platform === 'win32' && command === 'npm';
  try {
    return execFileSync(windowsScript ? join(system32, 'cmd.exe') : command, windowsScript ? ['/d', '/s', '/c', command, ...args] : args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: minutes * 60_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: { ...process.env, TEMP: work, TMP: work, TMPDIR: work },
    });
  } catch (error) {
    const failure = /** @type {{ stdout?: string, stderr?: string, signal?: string }} */ (error);
    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim().split('\n').slice(-20).join('\n');
    console.log(output);
    return finish(2, `${step} failed${failure.signal ? `: it did not end within ${minutes} minutes` : ''}`);
  }
}

/**
 * @template T
 * @param {string} step @param {Promise<T>} promise @param {number} seconds
 * @returns {Promise<T>}
 */
function bounded(step, promise, seconds) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${step} did not end within ${seconds} s`)), seconds * 1000);
    }),
  ]);
}

if (process.platform !== 'win32') {
  finish(2, `this reproduction runs on Windows, not ${process.platform}`);
}

const systemFonts = /** @type {const} */ (['caption', 'icon', 'menu', 'message-box', 'small-caption', 'status-bar']);

// SystemParametersInfo(SPI_GETNONCLIENTMETRICS) and SPI_GETICONTITLELOGFONT, read in a thread set to the DPI awareness
// context given: -1 is DPI_AWARENESS_CONTEXT_UNAWARE, -4 DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2.
const metricsReader = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SystemFontMetrics {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct LOGFONT {
    public int lfHeight, lfWidth, lfEscapement, lfOrientation, lfWeight;
    public byte lfItalic, lfUnderline, lfStrikeOut, lfCharSet, lfOutPrecision, lfClipPrecision, lfQuality, lfPitchAndFamily;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string lfFaceName;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct NONCLIENTMETRICS {
    public int cbSize, iBorderWidth, iScrollWidth, iScrollHeight, iCaptionWidth, iCaptionHeight;
    public LOGFONT lfCaptionFont;
    public int iSmCaptionWidth, iSmCaptionHeight;
    public LOGFONT lfSmCaptionFont;
    public int iMenuWidth, iMenuHeight;
    public LOGFONT lfMenuFont, lfStatusFont, lfMessageFont;
    public int iPaddedBorderWidth;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SystemParametersInfoW(uint action, uint size, ref NONCLIENTMETRICS value, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SystemParametersInfoW(uint action, uint size, ref LOGFONT value, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern uint GetDpiForSystem();
  static string Font(string name, LOGFONT font) {
    return String.Format("\\"{0}\\":{{\\"height\\":{1},\\"face\\":\\"{2}\\"}}", name, font.lfHeight, font.lfFaceName);
  }
  public static string Read(int context) {
    IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(context));
    if (previous == IntPtr.Zero) throw new Exception("SetThreadDpiAwarenessContext failed");
    try {
      NONCLIENTMETRICS metrics = new NONCLIENTMETRICS();
      metrics.cbSize = Marshal.SizeOf(typeof(NONCLIENTMETRICS));
      if (!SystemParametersInfoW(0x29, (uint)metrics.cbSize, ref metrics, 0)) throw new Exception("SPI_GETNONCLIENTMETRICS failed");
      LOGFONT icon = new LOGFONT();
      if (!SystemParametersInfoW(0x1F, (uint)Marshal.SizeOf(typeof(LOGFONT)), ref icon, 0)) throw new Exception("SPI_GETICONTITLELOGFONT failed");
      return String.Format("{{\\"dpi\\":{0},\\"fonts\\":{{{1},{2},{3},{4},{5},{6}}}}}", GetDpiForSystem(),
        Font("caption", metrics.lfCaptionFont), Font("icon", icon), Font("menu", metrics.lfMenuFont),
        Font("message-box", metrics.lfMessageFont), Font("small-caption", metrics.lfSmCaptionFont), Font("status-bar", metrics.lfStatusFont));
    } finally {
      SetThreadDpiAwarenessContext(previous);
    }
  }
}
'@
'{"unaware":' + [SystemFontMetrics]::Read(-1) + ',"perMonitorV2":' + [SystemFontMetrics]::Read(-4) + '}'
`;
/** @typedef {{ dpi: number, fonts: Record<string, { height: number, face: string }> }} Metrics */
const metrics = /** @type {{ unaware: Metrics, perMonitorV2: Metrics }} */ (
  JSON.parse(run('reading SystemParametersInfo', join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', metricsReader], undefined, 2))
);

let checkout = process.env.PLAYWRIGHT_DIR;
if (!checkout) {
  checkout = join(work, 'playwright');
  run('git clone of microsoft/playwright', 'git', ['clone', '--quiet', '--depth', '1', 'https://github.com/microsoft/playwright.git', checkout]);
  run('npm ci', 'npm', ['ci', '--no-audit', '--no-fund'], checkout, 20);
  run('npm run build', 'npm', ['run', 'build'], checkout, 20);
}
const commit = run(`git rev-parse in ${checkout}`, 'git', ['rev-parse', '--short', 'HEAD'], checkout).trim();
const core = join(checkout, 'packages', 'playwright-core');
run('installing Firefox and WebKit', process.execPath, [join(core, 'cli.js'), 'install', 'firefox', 'webkit'], checkout, 20);

/** @typedef {{ version(): string, close(): Promise<void>, newPage(options: object): Promise<{ evaluate<R, A>(callback: (argument: A) => R, argument: A): Promise<R> }> }} Browser */
/** @type {Record<'firefox' | 'webkit', { launch(options: object): Promise<Browser> }>} */
let browserTypes;
try {
  browserTypes = await import(pathToFileURL(join(core, 'index.mjs')).href);
} catch (error) {
  finish(2, `${core} does not load: ${String(error).split('\n')[0]}`);
}

/** @type {Map<string, { version: string, devicePixelRatio: number, fonts: Record<string, string> }>} */
const reads = new Map();
for (const name of /** @type {const} */ (['firefox', 'webkit'])) {
  const browser = await browserTypes[name].launch({
    timeout: 60_000,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    env: { ...process.env, TEMP: work, TMP: work, TMPDIR: work },
  });
  openBrowsers.add(browser);
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 400, height: 300 } });
  const read = await bounded(
    `reading the system fonts in ${name}`,
    page.evaluate((fonts) => {
      const element = document.body.appendChild(document.createElement('div'));
      return {
        devicePixelRatio: window.devicePixelRatio,
        fonts: Object.fromEntries(
          fonts.map((font) => {
            element.style.font = font;
            const style = getComputedStyle(element);
            return [font, `${style.fontSize} ${style.fontFamily}`];
          }),
        ),
      };
    }, systemFonts),
    30,
  );
  reads.set(name, { version: browser.version(), ...read });
  await bounded(`closing ${name}`, browser.close(), 30);
  openBrowsers.delete(browser);
}

const firefox = reads.get('firefox');
const webkit = reads.get('webkit');
if (!firefox || !webkit) {
  finish(2, 'a browser read nothing');
}
const scale = metrics.perMonitorV2.dpi / 96;
console.log(
  `microsoft/playwright ${commit}, WebKit ${webkit.version}, Firefox ${firefox.version}, Node ${process.version}, ${process.platform} ${process.arch}, system DPI ${metrics.perMonitorV2.dpi} (display scale ${Math.round(scale * 100)} %)`,
);
for (const [name, read] of reads) {
  console.log(`${name} at deviceScaleFactor 1 (devicePixelRatio ${read.devicePixelRatio}): ${JSON.stringify(read.fonts)}`);
}

/** @type {string[]} */
const scaled = [];
/** @type {string[]} */
const other = [];
for (const font of systemFonts) {
  const atNinetySix = Math.abs(metrics.unaware.fonts[font].height);
  const perMonitor = Math.abs(metrics.perMonitorV2.fonts[font].height);
  const size = Number.parseFloat(webkit.fonts[font]);
  console.log(
    `${font}: SystemParametersInfo height ${metrics.unaware.fonts[font].height} (${metrics.unaware.fonts[font].face}) in a DPI-unaware thread, ${metrics.perMonitorV2.fonts[font].height} in a per-monitor aware v2 thread; WebKit computes ${size}px, Firefox ${Number.parseFloat(firefox.fonts[font])}px`,
  );
  if (atNinetySix === perMonitor) {
    finish(2, `the two heights of ${font} agree at ${perMonitor}, so the display scale cannot show the defect; run at a display scale other than 100 %`);
  }
  if (size === perMonitor) {
    scaled.push(font);
  } else if (size !== atNinetySix) {
    other.push(`${font} (${size}px)`);
  }
}

if (other.length > 0) {
  finish(2, `WebKit computes ${other.join(', ')} at neither the 96-DPI height nor the per-monitor aware one`);
}
if (scaled.length > 0) {
  finish(
    1,
    `microsoft/playwright ${commit} with WebKit ${webkit.version} at system DPI ${metrics.perMonitorV2.dpi} computes ${scaled.join(', ')} at the per-monitor aware heights, ${scale} times their 96-DPI sizes, under deviceScaleFactor 1`,
  );
}
finish(0, `microsoft/playwright ${commit} with WebKit ${webkit.version} at system DPI ${metrics.perMonitorV2.dpi} computes every system font at its 96-DPI size under deviceScaleFactor 1`);
