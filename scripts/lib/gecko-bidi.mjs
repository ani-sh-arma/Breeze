import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, buildUserJsFromBreezePrefs } from './breeze-prefs-parser.mjs';

const TEST_HARNESS_EXTRA_PREFS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.startup.page': 0,
  'browser.tabs.warnOnClose': false,
  'browser.tabs.warnOnCloseOtherTabs': false,
  'browser.sessionstore.resume_from_crash': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'trailhead.firstrun.didSeeAboutWelcome': true,
  'browser.aboutwelcome.enabled': false,
  'doh-rollout.disable-heuristics': true,
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
};

const BREEZE_OVERLAY_DIR = path.join(PROJECT_ROOT, 'overlay', 'browser', 'components', 'breeze');
const BREEZE_CONTENT_DIR = path.join(BREEZE_OVERLAY_DIR, 'content');
const BREEZE_CHROME_CSS = path.join(BREEZE_CONTENT_DIR, 'breeze-chrome.css');
const BREEZE_CONTENT_CSS = path.join(BREEZE_CONTENT_DIR, 'breeze-content.css');

export function resolveGeckoBinary() {
  const candidates = [
    process.env.BREEZE_GECKO_BIN,
    path.join(PROJECT_ROOT, 'engine', 'obj-breeze-artifact', 'dist', 'bin', 'breeze'),
    path.join(PROJECT_ROOT, 'engine', 'obj-breeze-release', 'dist', 'bin', 'breeze'),
    path.join(PROJECT_ROOT, 'engine', 'obj-breeze-artifact', 'dist', 'bin', 'firefox'),
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      return { binary: bin, mode: 'built-breeze' };
    }
  }
  return { binary: 'firefox', mode: 'system-firefox' };
}

function getClockTicksPerSec() {
  try {
    const out = execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim();
    const n = Number.parseInt(out, 10);
    return Number.isFinite(n) && n > 0 ? n : 100;
  } catch {
    return 100;
  }
}

const CLK_TCK = getClockTicksPerSec();

export function collectProcessTreePids(rootPid) {
  const childrenByParent = new Map();
  let entries = [];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return [rootPid];
  }

  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number.parseInt(name, 10);
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(')');
      if (rparen === -1) continue;
      const fields = stat.slice(rparen + 2).split(' ');
      const ppid = Number.parseInt(fields[1], 10);
      if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
      childrenByParent.get(ppid).push(pid);
    } catch {
      // exited
    }
  }

  const visited = new Set();
  const queue = [rootPid];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const child of childrenByParent.get(cur) || []) {
      queue.push(child);
    }
  }
  return Array.from(visited);
}

export function readProcessTreeMetrics(rootPid) {
  const pids = collectProcessTreePids(rootPid);
  let totalPssKB = 0;
  let totalRssKB = 0;
  let totalCpuTicks = 0;
  const processes = [];

  for (const pid of pids) {
    let pssKB = 0;
    let rssKB = 0;
    let cpuTicks = 0;
    let childReapedTicks = 0;
    let comm = '';

    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const lparen = stat.indexOf('(');
      const rparen = stat.lastIndexOf(')');
      comm = stat.slice(lparen + 1, rparen);
      const fields = stat.slice(rparen + 2).split(' ');
      const utime = Number.parseInt(fields[11], 10) || 0;
      const stime = Number.parseInt(fields[12], 10) || 0;
      const cutime = Number.parseInt(fields[13], 10) || 0;
      const cstime = Number.parseInt(fields[14], 10) || 0;
      cpuTicks = utime + stime;
      childReapedTicks = cutime + cstime;
    } catch {
      continue;
    }

    try {
      const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const pssMatch = rollup.match(/^Pss:\s+(\d+)\s+kB/m);
      const rssMatch = rollup.match(/^Rss:\s+(\d+)\s+kB/m);
      pssKB = pssMatch ? Number.parseInt(pssMatch[1], 10) : 0;
      rssKB = rssMatch ? Number.parseInt(rssMatch[1], 10) : 0;
    } catch {
      try {
        const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        const vmRss = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
        rssKB = vmRss ? Number.parseInt(vmRss[1], 10) : 0;
        pssKB = rssKB;
      } catch {
        continue;
      }
    }

    totalPssKB += pssKB;
    totalRssKB += rssKB;
    totalCpuTicks += cpuTicks;
    processes.push({ pid, comm, pssKB, rssKB, cpuTicks, childReapedTicks });
  }

  return {
    rootPid,
    processCount: processes.length,
    totalPssMB: Math.round((totalPssKB / 1024) * 10) / 10,
    totalRssMB: Math.round((totalRssKB / 1024) * 10) / 10,
    totalCpuTicks,
    processes,
  };
}

export async function sampleProcessTreeCpuPercent(rootPid, durationMs = 5000) {
  const before = readProcessTreeMetrics(rootPid);
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, durationMs));
  const elapsedSec = (performance.now() - t0) / 1000;
  const after = readProcessTreeMetrics(rootPid);

  const beforeByPid = new Map(before.processes.map((p) => [p.pid, p]));
  let perPidDeltaTicks = 0;
  for (const proc of after.processes) {
    const prev = beforeByPid.get(proc.pid);
    if (prev) {
      perPidDeltaTicks += Math.max(0, proc.cpuTicks - prev.cpuTicks);
      if (proc.pid === rootPid) {
        perPidDeltaTicks += Math.max(0, (proc.childReapedTicks || 0) - (prev.childReapedTicks || 0));
      }
    } else {
      perPidDeltaTicks += proc.cpuTicks;
    }
  }
  const aggDeltaTicks = Math.max(0, after.totalCpuTicks - before.totalCpuTicks);
  const deltaTicks = Math.max(perPidDeltaTicks, aggDeltaTicks);
  const cpuSeconds = deltaTicks / CLK_TCK;
  const cpuPercent = Math.round(((cpuSeconds / elapsedSec) * 100) * 100) / 100;
  return {
    cpuPercent,
    deltaTicks,
    elapsedSec: Math.round(elapsedSec * 100) / 100,
    processCount: after.processCount,
    pssMB: after.totalPssMB,
    rssMB: after.totalRssMB,
  };
}

export async function launchGeckoBiDi({
  name = 'verify',
  applyBreezePrefs = true,
  loadBreezeOverlayCss = applyBreezePrefs,
  extraPrefs = {},
  binaryOverride = null,
  startUrl = 'about:blank',
  headless = true,
  timeoutMs = 25000,
  profileDirOverride = null,
  keepProfileOnClose = false,
  rawFreshProfile = false,
} = {}) {
  const resolved = binaryOverride
    ? { binary: binaryOverride, mode: 'override' }
    : resolveGeckoBinary();

  const runId = `${name}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const profileDir = profileDirOverride || path.join(PROJECT_ROOT, 'build', 'test-profiles', runId);
  fs.mkdirSync(profileDir, { recursive: true });

  const mergedExtra = rawFreshProfile ? { ...extraPrefs } : { ...TEST_HARNESS_EXTRA_PREFS, ...extraPrefs };

  // When running against system Firefox (before engine/ omni.ja is built):
  //  1. Allow sandboxed content process (still at full sandbox level 4) to read ONLY Breeze's two child JSWindowActor files.
  //  2. Mirror overlay CSS into profile/chrome/ if loadBreezeOverlayCss is enabled.
  if (resolved.mode !== 'built-breeze' && applyBreezePrefs) {
    if (!mergedExtra['security.sandbox.content.read_path_whitelist']) {
      mergedExtra['security.sandbox.content.read_path_whitelist'] = [
        path.join(BREEZE_OVERLAY_DIR, 'BreezeCurtainChild.sys.mjs'),
        path.join(BREEZE_OVERLAY_DIR, 'BreezeDuskChild.sys.mjs'),
      ].join(',');
    }
  }
  if (loadBreezeOverlayCss && resolved.mode !== 'built-breeze') {
    mergedExtra['toolkit.legacyUserProfileCustomizations.stylesheets'] = true;
    const chromeDir = path.join(profileDir, 'chrome');
    fs.mkdirSync(chromeDir, { recursive: true });
    if (fs.existsSync(BREEZE_CHROME_CSS)) {
      fs.copyFileSync(BREEZE_CHROME_CSS, path.join(chromeDir, 'userChrome.css'));
    }
    if (fs.existsSync(BREEZE_CONTENT_CSS)) {
      fs.copyFileSync(BREEZE_CONTENT_CSS, path.join(chromeDir, 'userContent.css'));
    }
  }

  if (rawFreshProfile && Object.keys(mergedExtra).length === 0) {
    // Untouched fresh profile: let built Breeze defaults from breeze-prefs.js govern everything
  } else if (applyBreezePrefs) {
    fs.writeFileSync(path.join(profileDir, 'user.js'), buildUserJsFromBreezePrefs(mergedExtra), 'utf8');
  } else if (Object.keys(mergedExtra).length > 0) {
    const lines = Object.entries(mergedExtra).map(
      ([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`
    );
    fs.writeFileSync(path.join(profileDir, 'user.js'), `${lines.join('\n')}\n`, 'utf8');
  }

  const args = [
    ...(headless ? ['--headless'] : []),
    '--no-remote',
    '-profile',
    profileDir,
    '--remote-debugging-port=0',
    '--remote-allow-system-access',
    ...(startUrl ? [startUrl] : []),
  ];

  const env = {
    ...process.env,
    MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
  };
  if (headless) {
    env.MOZ_HEADLESS_WIDTH = '1280';
    env.MOZ_HEADLESS_HEIGHT = '800';
  } else if (process.env.WAYLAND_DISPLAY && !env.MOZ_ENABLE_WAYLAND) {
    env.MOZ_ENABLE_WAYLAND = '1';
  }

  const child = spawn(resolved.binary, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let closed = false;
  let ws = null;
  let realPid = child.pid;
  let nextId = 1;
  const pending = new Map();
  let outputBuf = '';
  const appendOut = (chunk) => {
    outputBuf += chunk.toString('utf8');
    if (outputBuf.length > 200000) {
      outputBuf = outputBuf.slice(-150000);
    }
  };
  child.stdout.on('data', appendOut);
  child.stderr.on('data', appendOut);
  let childExited = child.exitCode !== null || child.signalCode !== null;
  const exitPromise = new Promise((resolve) => {
    if (childExited) {
      resolve();
    } else {
      child.once('exit', () => {
        childExited = true;
        resolve();
      });
    }
  });

  function send(method, params = {}, cmdTimeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`BiDi socket is not open for ${method}`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`BiDi command timeout: ${method}`));
      }, cmdTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('BiDi session closed'));
      pending.delete(id);
    }
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        await Promise.race([
          send('browser.close', {}, 1500).catch(() => {}),
          new Promise((r) => setTimeout(r, 800)),
        ]);
        ws.close();
      }
    } catch {
      // ignore
    }

    const allPids = new Set([realPid, child.pid].filter(Boolean));
    for (const root of [realPid, child.pid].filter(Boolean)) {
      for (const p of collectProcessTreePids(root)) {
        allPids.add(p);
      }
    }

    for (const pid of allPids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already exited
      }
    }

    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 2000))]);
    await new Promise((r) => setTimeout(r, 250));

    for (const pid of allPids) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
    if (!childExited) {
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 500))]);
    }
    if (!keepProfileOnClose) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  };

  const onSig = () => {
    cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  let session;
  let chromeContext;
  let contentContext;
  let evaluateInContext;
  let chromeEval;
  let contentEval;
  let appInfo;

  try {
    const bidiUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WebDriver BiDi endpoint.\nOutput:\n${outputBuf.slice(-1500)}`));
      }, timeoutMs);

      const onChunk = (chunk) => {
        outputBuf += chunk.toString('utf8');
        const m = outputBuf.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Gecko exited prematurely (code=${code}) before BiDi ready.\nOutput:\n${outputBuf.slice(-1500)}`));
      });
    });

    ws = new WebSocket(`${bidiUrl}/session`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('BiDi WebSocket open timeout')), 10000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject, timer } = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.type === 'error') {
          reject(new Error(`BiDi ${msg.error}: ${msg.message}`));
        } else {
          resolve(msg.result);
        }
      }
    };

    session = await send('session.new', { capabilities: {} });
    const chromeTree = await send('browsingContext.getTree', { 'moz:scope': 'chrome' });
    chromeContext = chromeTree.contexts?.[0]?.context;
    if (!chromeContext) {
      throw new Error('Failed to acquire Gecko chrome browsing context via moz:scope="chrome"');
    }

    const contentTree = await send('browsingContext.getTree', {});
    contentContext = contentTree.contexts?.[0]?.context;

    evaluateInContext = async function evaluateInContextImpl(context, expression, { awaitPromise = false } = {}) {
      const res = await send('script.evaluate', {
        expression,
        target: { context },
        awaitPromise,
      });
      if (res.type === 'exception') {
        throw new Error(`Script exception: ${res.exceptionDetails?.text || JSON.stringify(res)}`);
      }
      return unwrapBiDiRemoteValue(res.result);
    };

    chromeEval = (expression, opts) => evaluateInContext(chromeContext, expression, opts);
    contentEval = (ctx, expression, opts) => evaluateInContext(ctx, expression, opts);

    const infoJson = await chromeEval(
      'JSON.stringify({ pid: Services.appinfo.processID, name: Services.appinfo.name, version: Services.appinfo.version })'
    );
    appInfo = JSON.parse(infoJson);
    if (typeof appInfo.pid === 'number' && appInfo.pid > 0) {
      realPid = appInfo.pid;
    }
  } catch (err) {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    await cleanup();
    throw err;
  }

  async function registerBreezeModules() {
    if (resolved.mode === 'built-breeze') {
      return 'resource:///modules/breeze/';
    }
    const manifestPath = path.join(profileDir, 'breeze-overlay.manifest');
    const contentUri = `file://${BREEZE_CONTENT_DIR.replace(/\\/g, '/')}/`;
    const overlayUri = `file://${BREEZE_OVERLAY_DIR.replace(/\\/g, '/')}/`;
    fs.writeFileSync(
      manifestPath,
      `content breeze ${contentUri}\nresource breeze-overlay ${overlayUri}\n`,
      'utf8'
    );

    await chromeEval(`(() => {
      const mf = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      mf.initWithPath(${JSON.stringify(manifestPath)});
      Components.manager.QueryInterface(Ci.nsIComponentRegistrar).autoRegister(mf);
      return true;
    })()`);
    return 'resource://breeze-overlay/';
  }

  async function navigate(context, url, wait = 'complete') {
    return send('browsingContext.navigate', { context, url, wait }, 25000);
  }

  async function captureScreenshot(context, outFile) {
    const res = await send('browsingContext.captureScreenshot', { context });
    const buf = Buffer.from(res.data, 'base64');
    if (outFile) {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, buf);
    }
    return buf;
  }

  return {
    binary: resolved.binary,
    mode: resolved.mode,
    appInfo,
    realPid,
    profileDir,
    session,
    chromeContext,
    contentContext,
    send,
    chromeEval,
    contentEval,
    registerBreezeModules,
    navigate,
    captureScreenshot,
    getOutputLog: () => outputBuf,
    getMetrics: () => readProcessTreeMetrics(realPid),
    sampleCpu: (ms = 5000) => sampleProcessTreeCpuPercent(realPid, ms),
    close: async () => {
      process.removeListener('SIGINT', onSig);
      process.removeListener('SIGTERM', onSig);
      await cleanup();
    },
  };
}

function unwrapBiDiRemoteValue(val) {
  if (!val) return undefined;
  switch (val.type) {
    case 'undefined':
      return undefined;
    case 'null':
      return null;
    case 'string':
    case 'number':
    case 'boolean':
      return val.value;
    case 'array':
      return (val.value || []).map(unwrapBiDiRemoteValue);
    case 'object': {
      const obj = {};
      for (const [k, v] of val.value || []) {
        obj[k] = unwrapBiDiRemoteValue(v);
      }
      return obj;
    }
    default:
      return val.value ?? val;
  }
}
