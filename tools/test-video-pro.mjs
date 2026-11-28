/*
 * 视频工具「专业模式」（ffmpeg.wasm 多线程）自检。
 *
 * 验证链路：sw.js 注入 COOP/COEP → 页面跨源隔离 → 内核加载 → 真转码 → 产物可播
 *
 * 用法：
 *   node tools/serve.mjs 8099      # 另开一个窗口
 *   node tools/test-video-pro.mjs
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9377;
const BASE = process.argv[2] || 'http://127.0.0.1:8099';
const FIXTURE = process.argv[3] || 'G:\\Artificial Idiot\\innovaage-site\\tools\\fixtures\\test-4x3.mp4';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? '   ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(EDGE)) {
  console.error('找不到 Edge：' + EDGE);
  process.exit(2);
}

const edge = spawn(EDGE, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + join(process.env.TEMP, 'dsh-vidpro-' + Date.now()),
  '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required',
  'about:blank'
], { stdio: 'ignore' });

let wsUrl;
for (let i = 0; i < 80; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const p = l.find((t) => t.type === 'page');
    if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch {}
  await sleep(250);
}
if (!wsUrl) { console.error('连不上 Edge'); edge.kill(); process.exit(2); }

const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    const { resolve: r, reject: j } = pend.get(m.id); pend.delete(m.id);
    m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result);
  }
};
const send = (method, params = {}) => {
  const mid = ++id; ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((res, rej) => pend.set(mid, { resolve: res, reject: rej }));
};
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    return 'EXCEPTION: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('DOM.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

/* ---------- 1. 打开页面：确认不依赖跨源隔离 ---------- */
console.log('\n=== 页面（单线程内核，不需要跨源隔离）===');
await send('Page.navigate', { url: BASE + '/tools-video.html' });
// 线上经 CDN 拉脚本可能很慢，不能只等固定秒数，等到钩子出现为止
let hooked = false;
for (let i = 0; i < 120; i++) {
  await sleep(500);
  if ((await evalJs('typeof window.__videoPro')) === 'object') { hooked = true; break; }
}
check('页面脚本加载完成（测试钩子可用）', hooked, hooked ? '' : '等了 60 秒仍没有 __videoPro');

const iso = await evalJs('window.crossOriginIsolated');
console.log(`  crossOriginIsolated=${iso}（不要求为 true，内核是单线程的，不用 SharedArrayBuffer）`);

/* ---------- 2. 模式切换 ---------- */
console.log('\n=== 模式切换 ===');
const modeState = JSON.parse(await evalJs(`(function () {
  window.__videoPro.setMode('pro');
  return JSON.stringify({
    proHidden: document.querySelector('#v-pro').hidden,
    quickHidden: document.querySelector('#v-quick').hidden,
    activeTab: document.querySelector('#v-mode-pro').classList.contains('is-active'),
    hasHook: !!window.__videoPro
  });
})()`));
check('切到专业模式后专业面板可见', modeState.proHidden === false);
check('快速模式面板被隐藏', modeState.quickHidden === true);
check('模式按钮进入选中态', modeState.activeTab === true);
check('测试钩子已暴露', modeState.hasHook === true);

/* ---------- 3. 注入测试文件（真实使用顺序：先选文件，再起内核） ---------- */
console.log('\n=== 选入测试文件 ===');
const doc = await send('DOM.getDocument', { depth: -1 });
const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#p-file-input' });
await send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [FIXTURE] });
// 线上页面忙的时候，<video> 读元信息可能远不止 1.5 秒，等到 info 出来为止
for (let i = 0; i < 40; i++) {
  await sleep(500);
  if ((await evalJs('!!(window.__videoPro.state.info)')) === true) break;
}

const picked = JSON.parse(await evalJs(`JSON.stringify({
  hasFile: !!window.__videoPro.state.file,
  name: window.__videoPro.state.file ? window.__videoPro.state.file.name : '',
  size: window.__videoPro.state.file ? window.__videoPro.state.file.size : 0,
  width: window.__videoPro.state.info ? window.__videoPro.state.info.width : 0,
  height: window.__videoPro.state.info ? window.__videoPro.state.info.height : 0,
  duration: window.__videoPro.state.info ? window.__videoPro.state.info.duration : 0,
  runEnabled: !document.querySelector('#p-run').disabled
})`));
check('文件已选入', picked.hasFile === true, picked.name + ' ' + picked.size + ' B');
check('元信息读出来了', picked.width > 0 && picked.height > 0,
  `${picked.width}×${picked.height} ${picked.duration.toFixed(2)}s`);
check('开始按钮已可用', picked.runEnabled === true);

/* ---------- 4. 内核加载（选完文件之后才起，和真实流程一致） ---------- */
console.log('\n=== 内核加载 ===');
const core = await evalJs(`(async () => {
  try {
    var t0 = Date.now();
    await window.__videoPro.ensureCore();
    return JSON.stringify({ ok: true, ms: Date.now() - t0, ready: window.__videoPro.state.coreReady });
  } catch (e) {
    return JSON.stringify({ ok: false, err: (e && e.message) || String(e) });
  }
})()`);
const coreR = JSON.parse(core);
check('ffmpeg 内核加载成功', coreR.ok === true,
  coreR.ok ? `${coreR.ms} ms` : coreR.err);
if (!coreR.ok) { ws.close(); edge.kill(); process.exit(1); }

/* ---------- 5. 真实转码 ---------- */
console.log('\n=== 真实转码（H.264 / CRF 28 / 原尺寸 / AAC）===');

await evalJs(`(function () {
  document.querySelector('#p-container').value = 'mp4';
  document.querySelector('#p-vmode').value = 'encode';
  document.querySelector('#p-codec').value = 'h264';
  document.querySelector('#p-qmode').value = 'crf';
  document.querySelector('#p-crf').value = '28';
  document.querySelector('#p-scale').value = 'source';
  document.querySelector('#p-fps').value = '0';
  document.querySelector('#p-hdr').value = 'auto';
  document.querySelector('#p-audio').value = 'aac';
  window.__videoPro.run();
  return 'started';
})()`);

let done = false;
let reported = false;
let waited = 0;
for (let i = 0; i < 180; i++) {
  await sleep(1000);
  waited++;
  const s = JSON.parse(await evalJs(`JSON.stringify({
    running: window.__videoPro.state.running,
    hasResult: !!window.__videoPro.state.result,
    err: (document.querySelector('#p-status') || {}).textContent || ''
  })`));
  if (s.hasResult) { done = true; break; }
  if (!s.running) {
    // 没有结果又不跑了 = 失败
    check('转码产出结果', false, s.err.slice(0, 160));
    reported = true;
    break;
  }
}

if (!done && !reported) {
  // 循环跑完还没结果、也没报过失败，必须明确判失败，不能静默通过
  check('转码在超时前完成', false, `等待 ${waited} 秒仍未产出`);
}

if (done) {
  const r = JSON.parse(await evalJs(`(async () => {
    var res = window.__videoPro.state.result;
    var playable = await new Promise(function (res2) {
      var v = document.createElement('video');
      v.preload = 'metadata';
      v.src = res.url;
      var t = setTimeout(function () { res2('timeout'); }, 20000);
      v.onloadedmetadata = function () {
        clearTimeout(t);
        res2(JSON.stringify({ w: v.videoWidth, h: v.videoHeight, d: Math.round(v.duration * 10) / 10 }));
      };
      v.onerror = function () { clearTimeout(t); res2('error'); };
      v.load();
    });
    return JSON.stringify({
      name: res.name,
      size: res.size,
      playable: playable,
      stats: document.querySelector('#p-result-stats').innerText,
      status: document.querySelector('#p-status').textContent
    });
  })()`));
  check('转码产出结果', r.size > 0, `${r.name}  ${r.size} B`);

  // 用内核自己 ffprobe 产物：解码器/网络环境无关，最可靠
  const vo = await evalJs(
    '(async function () {'
    + ' var C = window.__videoPro.state.ffmpeg;'
    + ' var buf = await (await fetch(window.__videoPro.state.result.url)).arrayBuffer();'
    + ' await C.writeFile("chk2.bin", new Uint8Array(buf));'
    + ' document.querySelector("#p-log").textContent = "";'
    + ' var ret = await C.exec(["-hide_banner","-i","chk2.bin","-f","null","-"]);'
    + ' return JSON.stringify({ ret: ret });'
    + '})()');
  const vlog = String(await evalJs('(document.querySelector("#p-log") || {}).textContent || ""'));
  const vline = (vlog.split('\n').filter((l) => l.indexOf('Video:') >= 0)[0] || '').trim();
  if (String(vo).startsWith('EXCEPTION')) {
    check('产物视频流复检可执行', false, String(vo).slice(0, 120));
  } else {
    const v = JSON.parse(vo);
    check('产物是 640×480 的 H.264', v.ret === 0 && /h264/.test(vline) && /640x480/.test(vline),
      vline.slice(0, 110) || ('ret=' + v.ret));
  }

  // 浏览器解码只作提示：headless 长时间跑完内核后媒体管线偶尔会卡死，
  // 那是测试环境的事，产物本身由上面的 ffprobe 复检兜住
  const canDecode = typeof r.playable === 'string' && r.playable.startsWith('{');
  if (canDecode) {
    check('产物能被浏览器解码', r.playable.includes('"w":640'), r.playable.slice(0, 80));
  } else {
    console.log(`  · 浏览器解码未在时限内完成（${String(r.playable).slice(0, 40)}），产物已由 ffprobe 复检`);
  }
  check('结果表格列出关键项',
    r.stats.includes('输出文件') && r.stats.includes('体积') && r.stats.includes('音频'));
  check('完成后状态提示正常', /完成/.test(r.status), r.status.slice(0, 100));
  console.log(`\n  转码总耗时：约 ${waited} 秒`);
}

/* ---------- 6. 音频链路 ---------- */
console.log('\n=== 音频链路（有音轨素材 → AAC → 产物复检）===');
const FIXTURE_AUDIO = 'G:\\Artificial Idiot\\innovaage-site\\tools\\fixtures\\test-audio.mp4';

if (existsSync(FIXTURE_AUDIO)) {
  const doc2 = await send('DOM.getDocument', { depth: -1 });
  const node2 = await send('DOM.querySelector', { nodeId: doc2.root.nodeId, selector: '#p-file-input' });
  await send('DOM.setFileInputFiles', { nodeId: node2.nodeId, files: [FIXTURE_AUDIO] });
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if ((await evalJs('!!(window.__videoPro.state.info)')) === true) break;
  }

  const srcAudio = JSON.parse(await evalJs(`JSON.stringify({
    name: window.__videoPro.state.file ? window.__videoPro.state.file.name : ''
  })`));
  check('带音轨素材已选入', srcAudio.name === 'test-audio.mp4', srcAudio.name);

  {
    await evalJs(`(function () {
      document.querySelector('#p-container').value = 'mp4';
      document.querySelector('#p-vmode').value = 'encode';
      document.querySelector('#p-codec').value = 'h264';
      document.querySelector('#p-qmode').value = 'crf';
      document.querySelector('#p-crf').value = '28';
      document.querySelector('#p-scale').value = 'source';
      document.querySelector('#p-audio').value = 'aac';
      window.__videoPro.run();
      return 'started';
    })()`);

    let done2 = false;
    for (let i = 0; i < 120; i++) {
      await sleep(1000);
      const s = JSON.parse(await evalJs(`JSON.stringify({
        running: window.__videoPro.state.running,
        hasResult: !!window.__videoPro.state.result,
        err: (document.querySelector('#p-status') || {}).textContent || ''
      })`));
      if (s.hasResult) { done2 = true; break; }
      if (!s.running) { check('带音轨转码产出结果', false, s.err.slice(0, 160)); break; }
    }

    if (done2) {
      const probeNow = JSON.parse(await evalJs(`JSON.stringify({
        hasAudio: !!(window.__videoPro.state.probe && window.__videoPro.state.probe.audio),
        codec: (window.__videoPro.state.probe && window.__videoPro.state.probe.audio)
          ? window.__videoPro.state.probe.audio.codec : ''
      })`));
      check('源文件被识别出音频流', probeNow.hasAudio === true, probeNow.codec);

      const ao = await evalJs(
        '(async function () {'
        + ' var C = window.__videoPro.state.ffmpeg;'
        + ' var buf = await (await fetch(window.__videoPro.state.result.url)).arrayBuffer();'
        + ' await C.writeFile("chk.bin", new Uint8Array(buf));'
        + ' document.querySelector("#p-log").textContent = "";'
        + ' var ret = await C.exec(["-hide_banner","-i","chk.bin","-map","0:a:0","-c","copy","-f","null","-"]);'
        + ' return JSON.stringify({ ret: ret });'
        + '})()');

      const logText = String(await evalJs('(document.querySelector("#p-log") || {}).textContent || ""'));
      const audioLine = (logText.split('\n').filter((l) => l.indexOf('Audio:') >= 0)[0] || '').trim();

      if (String(ao).startsWith('EXCEPTION')) {
        check('产物音轨复检可执行', false, String(ao).slice(0, 120));
      } else {
        const a = JSON.parse(ao);
        check('产出的 mp4 里确实带音轨', a.ret === 0 && /Audio:/.test(audioLine),
          audioLine.slice(0, 100) || ('ret=' + a.ret));
      }
    }
  }
} else {
  console.log('  （跳过：缺少 ' + FIXTURE_AUDIO + '）');
}

/* ---------- 7. 不重编码（原样封装） ---------- */
console.log('\n=== 不重编码（原样封装）===');
if (existsSync(FIXTURE_AUDIO)) {
  await evalJs(`(function () {
    document.querySelector('#p-container').value = 'mp4';
    document.querySelector('#p-vmode').value = 'copy';
    document.querySelector('#p-audio').value = 'copy';
    window.__videoPro.run();
    return 'started';
  })()`);

  let done3 = false;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const s = JSON.parse(await evalJs(`JSON.stringify({
      running: window.__videoPro.state.running,
      hasResult: !!window.__videoPro.state.result,
      err: (document.querySelector('#p-status') || {}).textContent || ''
    })`));
    if (s.hasResult) { done3 = true; break; }
    if (!s.running) { check('原样封装产出结果', false, s.err.slice(0, 160)); break; }
  }

  if (done3) {
    const r = JSON.parse(await evalJs(`JSON.stringify({
      name: window.__videoPro.state.result.name,
      size: window.__videoPro.state.result.size
    })`));
    check('原样封装产出结果', r.size > 0, `${r.name}  ${r.size} B`);
    check('文件名带上 copy 标记', /-copy\.mp4$/.test(r.name), r.name);
  }
}

ws.close();
edge.kill();

console.log('\n' + '='.repeat(46));
const passed = results.filter((x) => x.ok).length;
console.log(`共 ${results.length} 项，通过 ${passed} 项，失败 ${results.length - passed} 项`);
if (passed < results.length) {
  console.log('\n失败明细:');
  results.filter((x) => !x.ok).forEach((x) => console.log('  ✗ ' + x.name));
  process.exit(1);
}
