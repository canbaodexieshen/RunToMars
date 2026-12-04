/**
 * COROS 运动轨迹无损坐标转换器主交互逻辑
 * 支持 .fit / .gpx 混合批量处理、设置抽屉（默认 Skip 48）、导入后上传区自动收缩、Web Share API 与离线 ZIP 打包
 */
(function () {
  'use strict';

  const { wgs84ToGcj02, gcj02ToWgs84, haversineMeters } =
    window.CorosCoordTransform;
  const { patchFitBuffer } = window.CorosFitPatcher;
  const { patchGpxText } = window.CorosGpxPatcher;
  const { createZipBlob } = window.CorosMiniZip;

  const STORAGE_KEY = 'coros_converter_settings_v1';

  let currentMode = 'wgs2gcj'; // 'wgs2gcj' | 'gcj2wgs'
  let appleFixEnabled = true;
  let skipLeadingPoints = 48;
  /** @type {Array<{id: string, file: File, rawBuffer: ArrayBuffer, ext: string, baseName: string, result?: any, error?: string}>} */
  let fileItems = [];

  // 读取持久化设置
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (typeof saved.appleFixEnabled === 'boolean') {
        appleFixEnabled = saved.appleFixEnabled;
      }
      if (Number.isFinite(saved.skipLeadingPoints)) {
        skipLeadingPoints = Math.max(0, Math.floor(saved.skipLeadingPoints));
      }
    }
  } catch (_) {}

  function saveSettings() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ appleFixEnabled, skipLeadingPoints })
      );
    } catch (_) {}
  }

  const segButtons = document.querySelectorAll('.seg-btn');
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsModal = document.getElementById('settingsModal');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const doneSettingsBtn = document.getElementById('doneSettingsBtn');
  const appleFixToggle = document.getElementById('appleFixToggle');
  const skipControls = document.getElementById('skipControls');
  const skipCountInput = document.getElementById('skipCountInput');
  const presetBtns = document.querySelectorAll('.preset-btn');
  const dropzone = document.getElementById('dropzone');
  const dropzoneTitle = document.getElementById('dropzoneTitle');
  const fileInput = document.getElementById('fileInput');
  const pasteClipboardBtn = document.getElementById('pasteClipboardBtn');
  const listSection = document.getElementById('listSection');
  const fileListEl = document.getElementById('fileList');
  const countLabel = document.getElementById('countLabel');
  const clearBtn = document.getElementById('clearBtn');
  const batchBar = document.getElementById('batchBar');
  const batchZipBtn = document.getElementById('batchZipBtn');
  const batchClearBtn = document.getElementById('batchClearBtn');
  const toastEl = document.getElementById('toast');

  // 初始化设置控件状态
  appleFixToggle.checked = appleFixEnabled;
  skipCountInput.value = String(skipLeadingPoints);
  skipControls.hidden = !appleFixEnabled;
  syncPresetHighlight();

  // 注册 PWA Service Worker（仅在 HTTPS / localhost 环境下生效）
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost')
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toastEl.classList.remove('show'), 2400);
  }

  function getTransformFn() {
    return currentMode === 'wgs2gcj' ? wgs84ToGcj02 : gcj02ToWgs84;
  }

  function getEffectiveSkipCount() {
    if (currentMode !== 'wgs2gcj' || !appleFixEnabled) return 0;
    return Math.max(0, Math.floor(Number(skipLeadingPoints) || 0));
  }

  function getOutputFileName(baseName, ext) {
    const suffix = currentMode === 'wgs2gcj' ? '_gcj02' : '_wgs84';
    return `${baseName}${suffix}.${ext}`;
  }

  function syncPresetHighlight() {
    const val = String(appleFixEnabled ? skipLeadingPoints : 0);
    presetBtns.forEach((b) =>
      b.classList.toggle('active', b.dataset.skip === val)
    );
  }

  function formatBytes(bytes) {
    return bytes.toLocaleString('en-US') + ' B';
  }

  // 设置面板开关
  function openSettings() {
    settingsModal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeSettings() {
    settingsModal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  settingsBtn.addEventListener('click', openSettings);
  closeSettingsBtn.addEventListener('click', closeSettings);
  doneSettingsBtn.addEventListener('click', closeSettings);
  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeSettings();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !settingsModal.hidden) closeSettings();
  });

  // 切换转换方向并自动重算已导入文件
  segButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (mode === currentMode) return;
      currentMode = mode;
      segButtons.forEach((b) => {
        const active = b.dataset.mode === currentMode;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      if (fileItems.length > 0) {
        reprocessAll();
      }
    });
  });

  appleFixToggle.addEventListener('change', () => {
    appleFixEnabled = appleFixToggle.checked;
    skipControls.hidden = !appleFixEnabled;
    syncPresetHighlight();
    saveSettings();
    if (fileItems.length > 0) reprocessAll();
  });

  skipCountInput.addEventListener('input', () => {
    skipLeadingPoints = Math.max(0, parseInt(skipCountInput.value, 10) || 0);
    syncPresetHighlight();
    saveSettings();
    if (fileItems.length > 0) reprocessAll();
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = parseInt(btn.dataset.skip, 10) || 0;
      skipLeadingPoints = v;
      skipCountInput.value = String(v);
      appleFixEnabled = v > 0;
      appleFixToggle.checked = appleFixEnabled;
      skipControls.hidden = !appleFixEnabled;
      syncPresetHighlight();
      saveSettings();
      if (fileItems.length > 0) reprocessAll();
    });
  });

  // 上传交互（点击、键盘、拖拽）
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(Array.from(e.target.files));
      fileInput.value = '';
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files.length > 0) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  // 检测 ArrayBuffer 是否包含 .FIT 头部魔数
  function isFitMagicBuffer(buf) {
    if (!buf || buf.byteLength < 14) return false;
    const b = new Uint8Array(buf);
    return (
      (b[0] === 12 || b[0] === 14) &&
      b[8] === 0x2e &&
      b[9] === 0x46 &&
      b[10] === 0x49 &&
      b[11] === 0x54
    );
  }

  // 尝试从粘贴文本解析 GPX 或 Base64 FIT
  function tryExtractFileFromText(text) {
    if (!text) return null;
    const trimmed = text.trim();
    if (/<gpx[\s>]/i.test(trimmed)) {
      return new File([trimmed], `clipboard_${Date.now()}.gpx`, {
        type: 'application/gpx+xml',
      });
    }
    // 兼容 Base64 编码的 FIT（如通过 iOS 快捷指令写入剪贴板）
    const cleanB64 = trimmed.replace(/\s+/g, '');
    if (cleanB64.length >= 24 && /^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
      try {
        const bin = atob(cleanB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (isFitMagicBuffer(bytes.buffer)) {
          return new File([bytes.buffer], `clipboard_${Date.now()}.fit`, {
            type: 'application/vnd.ant.fit',
          });
        }
      } catch (_) {}
    }
    return null;
  }

  // 点击「从剪贴板导入」按钮（支持异步 Clipboard API，兼容二进制 FIT、GPX XML 与 Base64 FIT）
  pasteClipboardBtn.addEventListener('click', async () => {
    if (!navigator.clipboard) {
      showToast('当前浏览器环境不支持剪贴板 API（需在 HTTPS 下使用）');
      return;
    }

    const foundFiles = [];
    let sawOnlyText = false;

    try {
      if (typeof navigator.clipboard.read === 'function') {
        const items = await navigator.clipboard.read();
        for (const clipItem of items) {
          for (const type of clipItem.types) {
            const lower = type.toLowerCase();
            if (
              lower.includes('fit') ||
              lower === 'application/octet-stream' ||
              lower === 'public.data'
            ) {
              const blob = await clipItem.getType(type);
              const buf = await blob.arrayBuffer();
              if (isFitMagicBuffer(buf)) {
                foundFiles.push(
                  new File([buf], `clipboard_${Date.now()}.fit`, {
                    type: 'application/vnd.ant.fit',
                  })
                );
              }
            } else if (
              lower.includes('gpx') ||
              lower.includes('xml') ||
              lower === 'text/plain'
            ) {
              const blob = await clipItem.getType(type);
              const text = await blob.text();
              const extracted = tryExtractFileFromText(text);
              if (extracted) {
                foundFiles.push(extracted);
              } else if (text.trim().length > 0) {
                sawOnlyText = true;
              }
            }
          }
        }
      } else if (typeof navigator.clipboard.readText === 'function') {
        const text = await navigator.clipboard.readText();
        const extracted = tryExtractFileFromText(text);
        if (extracted) {
          foundFiles.push(extracted);
        } else if (text.trim().length > 0) {
          sawOnlyText = true;
        }
      }
    } catch (err) {
      if (err && err.name === 'NotAllowedError') {
        showToast('未获得剪贴板读取权限，请在系统提示时点击“粘贴”');
        return;
      }
      showToast('剪贴板读取失败：iOS Safari 限制读取二进制文件，建议先保存到“文件”');
      return;
    }

    if (foundFiles.length > 0) {
      await handleFiles(foundFiles);
      showToast(`已从剪贴板导入 ${foundFiles.length} 个轨迹文件`);
    } else if (sawOnlyText) {
      showToast('iOS 剪贴板仅返回了文件名文本，未暴露 .fit 二进制，建议先保存到“文件”或配合快捷指令 Base64 拷贝');
    } else {
      showToast('剪贴板中未检测到 .fit / .gpx 数据（iOS Safari 暂不开放二进制文件剪贴板）');
    }
  });

  // 支持全局粘贴事件（桌面端 Ctrl/Cmd+V 或系统粘贴菜单直接粘贴文件）
  document.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    if (dt.files && dt.files.length > 0) {
      e.preventDefault();
      handleFiles(Array.from(dt.files));
      return;
    }
    const text = dt.getData('text/plain');
    const extracted = tryExtractFileFromText(text);
    if (extracted) {
      e.preventDefault();
      handleFiles([extracted]);
    }
  });

  function clearAllFiles() {
    fileItems = [];
    renderList();
  }

  clearBtn.addEventListener('click', clearAllFiles);
  batchClearBtn.addEventListener('click', clearAllFiles);

  // 一键打包下载 (.zip)
  batchZipBtn.addEventListener('click', () => {
    const validItems = fileItems.filter((x) => x.result && !x.error);
    if (validItems.length === 0) return;

    const entries = validItems.map((item) => ({
      name: getOutputFileName(item.baseName, item.ext),
      data: item.result.buffer,
    }));

    const zipBlob = createZipBlob(entries);
    const now = new Date();
    const stamp =
      String(now.getFullYear()) +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0');
    const suffix = currentMode === 'wgs2gcj' ? 'gcj02' : 'wgs84';
    const zipName = `coros_${suffix}_${stamp}.zip`;

    triggerBlobDownload(zipBlob, zipName);
    showToast(`已打包下载 ${validItems.length} 个文件 (${zipName})`);
  });

  async function handleFiles(files) {
    const transformFn = getTransformFn();
    for (const file of files) {
      const m = file.name.match(/^(.*)\.([^.]+)$/);
      const baseName = m ? m[1] : file.name;
      const ext = m ? m[2].toLowerCase() : '';
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      if (ext !== 'fit' && ext !== 'gpx') {
        fileItems.unshift({
          id,
          file,
          rawBuffer: new ArrayBuffer(0),
          ext: ext || 'unknown',
          baseName,
          error: '仅支持 .fit 或 .gpx 格式文件',
        });
        continue;
      }

      try {
        const rawBuffer = await file.arrayBuffer();
        const item = { id, file, rawBuffer, ext, baseName };
        runPatchOnItem(item, transformFn);
        fileItems.unshift(item);
      } catch (err) {
        fileItems.unshift({
          id,
          file,
          rawBuffer: new ArrayBuffer(0),
          ext,
          baseName,
          error: err && err.message ? err.message : '读取文件失败',
        });
      }
    }
    renderList();
  }

  function runPatchOnItem(item, transformFn) {
    try {
      item.error = undefined;
      const opts = { skipLeadingPoints: getEffectiveSkipCount() };
      if (item.ext === 'fit') {
        item.result = patchFitBuffer(item.rawBuffer, transformFn, opts);
      } else {
        const decoder = new TextDecoder('utf-8');
        const text = decoder.decode(item.rawBuffer);
        item.result = patchGpxText(text, transformFn, opts);
      }
    } catch (err) {
      item.result = undefined;
      item.error = err && err.message ? err.message : '转换失败';
    }
  }

  function reprocessAll() {
    const transformFn = getTransformFn();
    for (const item of fileItems) {
      if (item.ext === 'fit' || item.ext === 'gpx') {
        runPatchOnItem(item, transformFn);
      }
    }
    renderList();
  }

  function buildTrackSvg(trackBefore, trackAfter) {
    if (!trackBefore || trackBefore.length < 2) {
      return `<svg class="track-svg" viewBox="0 0 88 68"><text x="44" y="37" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.5">无轨迹点</text></svg>`;
    }
    const step = Math.max(1, Math.floor(trackBefore.length / 250));
    const ptsA = [];
    const ptsB = [];
    let minLat = Infinity,
      maxLat = -Infinity,
      minLon = Infinity,
      maxLon = -Infinity;

    for (let i = 0; i < trackBefore.length; i += step) {
      const [la1, lo1] = trackBefore[i];
      const [la2, lo2] = trackAfter[i];
      ptsA.push([la1, lo1]);
      ptsB.push([la2, lo2]);
      if (la1 < minLat) minLat = la1;
      if (la1 > maxLat) maxLat = la1;
      if (lo1 < minLon) minLon = lo1;
      if (lo1 > maxLon) maxLon = lo1;
      if (la2 < minLat) minLat = la2;
      if (la2 > maxLat) maxLat = la2;
      if (lo2 < minLon) minLon = lo2;
      if (lo2 > maxLon) maxLon = lo2;
    }

    const w = 88,
      h = 68,
      pad = 8;
    const spanLon = Math.max(maxLon - minLon, 1e-6);
    const spanLat = Math.max(maxLat - minLat, 1e-6);
    const scale = Math.min((w - pad * 2) / spanLon, (h - pad * 2) / spanLat);
    const offX = (w - spanLon * scale) / 2;
    const offY = (h - spanLat * scale) / 2;

    const toXY = ([lat, lon]) => {
      const x = offX + (lon - minLon) * scale;
      const y = h - (offY + (lat - minLat) * scale);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };

    const polyBefore = ptsA.map(toXY).join(' ');
    const polyAfter = ptsB.map(toXY).join(' ');

    return `
      <svg class="track-svg" viewBox="0 0 88 68" aria-label="轨迹偏移预览">
        <polyline fill="none" stroke="#9ca3af" stroke-width="1.3" stroke-dasharray="2,2" points="${polyBefore}" />
        <polyline fill="none" stroke="#10b981" stroke-width="1.7" points="${polyAfter}" />
      </svg>
    `;
  }

  function renderList() {
    const hasFiles = fileItems.length > 0;
    dropzone.classList.toggle('compact', hasFiles);
    dropzoneTitle.textContent = hasFiles
      ? '拖入或点击继续添加 .fit / .gpx'
      : '点击选择或拖入 .fit / .gpx 文件';

    if (!hasFiles) {
      listSection.hidden = true;
      batchBar.hidden = true;
      fileListEl.innerHTML = '';
      return;
    }

    listSection.hidden = false;
    const validCount = fileItems.filter((x) => x.result && !x.error).length;
    countLabel.textContent = `已处理 ${fileItems.length} 个文件`;
    batchBar.hidden = validCount < 2;
    batchZipBtn.textContent = `全部打包下载 (${validCount} 个文件 .zip)`;

    fileListEl.innerHTML = fileItems
      .map((item) => {
        if (item.error) {
          return `
            <div class="card">
              <div class="card-top">
                <div class="file-title">${escapeHtml(item.file.name)}</div>
                <span class="ext-badge">${escapeHtml(item.ext.toUpperCase())}</span>
              </div>
              <div class="metrics">
                <span class="pill err">转换失败：${escapeHtml(item.error)}</span>
              </div>
            </div>
          `;
        }

        const r = item.result;
        const outName = getOutputFileName(item.baseName, item.ext);
        const isFit = item.ext === 'fit';
        const sizeSame = r.originalBytes === r.outputBytes;

        const sizeBadge = isFit
          ? sizeSame
            ? `<span class="pill ok">字节无损：${formatBytes(r.outputBytes)}</span>`
            : `<span class="pill err">字节异常：${r.originalBytes} → ${r.outputBytes}</span>`
          : `<span class="pill ok">XML 无损：${formatBytes(r.outputBytes)}</span>`;

        const crcPill = isFit
          ? `<span class="pill">CRC-16：${r.oldCrcHex} → ${r.newCrcHex}</span>`
          : '';

        let sampleHtml = '未检测到中国大陆境内有效坐标（未做偏移）';
        if (r.firstPairSample) {
          const [bLat, bLon] = r.firstPairSample.before;
          const [aLat, aLon] = r.firstPairSample.after;
          const dist = haversineMeters(bLat, bLon, aLat, aLon);
          sampleHtml = `
            <div>转换前：${bLat.toFixed(7)}, ${bLon.toFixed(7)}</div>
            <div>转换后：${aLat.toFixed(7)}, ${aLon.toFixed(7)}</div>
            <div>纠偏量：约 ${dist.toFixed(1)} 米${
              r.skippedLeadingPoints > 0
                ? `（首段 ${r.skippedLeadingPoints} 点已适配 Apple 健身）`
                : ''
            }</div>
          `;
        }

        return `
          <div class="card" data-id="${item.id}">
            <div class="card-top">
              <div>
                <div class="file-title">${escapeHtml(item.file.name)}</div>
                <div class="file-out-name">→ ${escapeHtml(outName)}</div>
              </div>
              <span class="ext-badge">${escapeHtml(item.ext.toUpperCase())}</span>
            </div>
            <div class="metrics">
              <span class="pill ok">已转换 ${r.patchedTrackPoints.toLocaleString()} 点${
                r.skippedLeadingPoints > 0
                  ? ` · 保留首段 ${r.skippedLeadingPoints} 点`
                  : ''
              }</span>
              ${sizeBadge}
              ${crcPill}
            </div>
            <div class="preview-box">
              ${buildTrackSvg(r.trackBefore, r.trackAfter)}
              <div class="coord-detail">${sampleHtml}</div>
            </div>
            <div class="actions">
              <button class="btn btn-primary" data-action="share" data-id="${item.id}">分享到 HealthFit</button>
              <button class="btn" data-action="download" data-id="${item.id}">下载</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  fileListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const item = fileItems.find((x) => x.id === btn.dataset.id);
    if (!item || !item.result) return;

    const outName = getOutputFileName(item.baseName, item.ext);
    const mimeType =
      item.ext === 'fit' ? 'application/octet-stream' : 'application/gpx+xml';

    if (btn.dataset.action === 'download') {
      triggerBlobDownload(
        new Blob([item.result.buffer], { type: mimeType }),
        outName
      );
      showToast(`已下载 ${outName}`);
      return;
    }

    if (btn.dataset.action === 'share') {
      // 优化 iOS Share Sheet 对 HealthFit 的 UTI 匹配：
      // 1) 绝不同时传 title/text（否则 iOS 会按混合内容过滤掉只接收单文件 UTI 的 HealthFit）
      // 2) .fit 优先传空 MIME（让 iOS 严格按 .fit 后缀识别为 FIT record UTI），其次 application/vnd.ant.fit，最后兜底
      const candidateMimes =
        item.ext === 'fit'
          ? ['', 'application/vnd.ant.fit', 'application/octet-stream']
          : ['application/gpx+xml', '', 'application/xml'];

      let shareFile = null;
      if (navigator.canShare) {
        for (const m of candidateMimes) {
          const candidate = new File([item.result.buffer], outName, {
            type: m,
          });
          try {
            if (navigator.canShare({ files: [candidate] })) {
              shareFile = candidate;
              break;
            }
          } catch (_) {}
        }
      }

      if (shareFile) {
        try {
          await navigator.share({ files: [shareFile] });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }

      triggerBlobDownload(
        new Blob([item.result.buffer], { type: mimeType }),
        outName
      );
      showToast('当前环境不支持直接分享该格式，已自动下载文件');
    }
  });

  function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        default:
          return '&#39;';
      }
    });
  }
})();
