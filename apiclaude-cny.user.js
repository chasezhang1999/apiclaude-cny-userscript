// ==UserScript==
// @name         API VibeCoding 人民币费用显示
// @namespace    https://github.com/chasezhang1999/apiclaude-cny-userscript
// @version      1.1.1
// @description  在 apiclaude.cc 显示真实人民币费用：海外模型 USD×分组倍率÷汇率，国产模型 CNY×倍率。汇率与分组可在右下角悬浮面板配置。
// @match        https://apiclaude.cc/*
// @run-at       document-idle
// @grant        none
// @license      MIT
// @homepageURL  https://github.com/chasezhang1999/apiclaude-cny-userscript
// @supportURL   https://github.com/chasezhang1999/apiclaude-cny-userscript/issues
// @updateURL    https://raw.githubusercontent.com/chasezhang1999/apiclaude-cny-userscript/main/apiclaude-cny.user.js
// @downloadURL  https://raw.githubusercontent.com/chasezhang1999/apiclaude-cny-userscript/main/apiclaude-cny.user.js
// ==/UserScript==

/*
 * 换算逻辑（apiclaude.cc 计费规则）：
 *   充值：1 CNY = 12.00 USD（余额以 USD 计）
 *   海外模型（anthropic/openai/gemini/grok/...）：官方 USD 价格 × 分组倍率 ÷ 12 = 真实人民币
 *   国产模型（chinese_ai 等，页面已标 ¥）：官方 CNY 价格 × 分组倍率 = 真实人民币
 * 汇率与每个平台使用的分组倍率可在右下角悬浮面板里配置，配置保存在 localStorage。
 */

(function () {
  'use strict';
  if (window.__vibeCnyLoaded) return;
  window.__vibeCnyLoaded = true;

  /* ============================== 配置 ============================== */
  const LS_KEY = 'vibecoding_cny_settings_v1';
  const DEFAULTS = { enabled: true, rate: 12, groups: {} };
  let settings = Object.assign({}, DEFAULTS, safeParse(localStorage.getItem(LS_KEY)));

  function safeParse(s) {
    try { return s ? JSON.parse(s) : {}; } catch (e) { return {}; }
  }
  function saveSettings() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (e) {}
  }

  const PLATFORM_LABELS = {
    anthropic: 'Claude (Anthropic)',
    openai: 'OpenAI',
    gemini: 'Gemini',
    grok: 'Grok (xAI)',
    chinese_ai: '国产AI (CNY计价)',
    seedance: 'Seedance',
    antigravity: 'Antigravity',
  };

  /* ============================== 数据 ============================== */
  let data = null;           // { platforms: {pf: {channel, groups[], models[]}}, userRates: {} }
  let dataPromise = null;

  function getToken() { return localStorage.getItem('auth_token') || ''; }

  async function loadData(force) {
    if (data && !force) return data;
    if (dataPromise && !force) return dataPromise;
    dataPromise = (async () => {
      const token = getToken();
      if (!token) return null;
      const headers = { Authorization: 'Bearer ' + token };
      try {
        const [chRes, grRes, rtRes] = await Promise.all([
          fetch('/api/v1/channels/available?timezone=Asia%2FShanghai', { headers }).then(r => r.json()),
          fetch('/api/v1/groups/available', { headers }).then(r => r.json()).catch(() => null),
          fetch('/api/v1/groups/rates', { headers }).then(r => r.json()).catch(() => null),
        ]);
        const channels = (chRes && chRes.data) || [];
        const groupsExtra = (grRes && grRes.data) || [];
        const groupsById = {};
        for (const g of groupsExtra) groupsById[g.id] = g;
        const platforms = {};
        for (const ch of channels) {
          for (const p of (ch.platforms || [])) {
            const groups = (p.groups || []).map(g => Object.assign({}, g, groupsById[g.id] || {}));
            platforms[p.platform] = { channel: ch.name, groups, models: p.supported_models || [] };
          }
        }
        data = { platforms, userRates: (rtRes && rtRes.data) || {} };
        return data;
      } catch (e) {
        console.warn('[vibe-cny] 数据加载失败', e);
        return null;
      } finally { dataPromise = null; }
    })();
    return dataPromise;
  }

  function findGroup(platform) {
    if (!data || !data.platforms[platform]) return null;
    const pl = data.platforms[platform];
    if (!pl.groups.length) return null;
    const gid = settings.groups[platform];
    return pl.groups.find(g => g.id === gid) || pl.groups[0];
  }

  /** 实际倍率：优先用户自定义倍率（/groups/rates），否则分组标准倍率；kind: token|image|video */
  function effectiveRate(platform, kind) {
    const g = findGroup(platform);
    if (!g) return 1;
    let rate = g.rate_multiplier != null ? g.rate_multiplier : 1;
    if (data.userRates[g.id] != null) rate = data.userRates[g.id];
    if (kind === 'image' && g.image_rate_multiplier != null) rate = g.image_rate_multiplier;
    if (kind === 'video' && g.video_rate_multiplier != null) rate = g.video_rate_multiplier;
    return rate;
  }

  function isCnyPlatform(platform) {
    return platform === 'chinese_ai' || platform === 'seedance';
  }

  /* ============================== 换算 ============================== */
  function cnyValue(price, platform, kind) {
    if (price == null || !isFinite(price)) return null;
    const mult = effectiveRate(platform, kind || 'token');
    if (isCnyPlatform(platform)) return price * mult;              // 已是 CNY
    return price * mult / settings.rate;                            // USD → CNY
  }

  function fmtCny(v) {
    if (v == null || !isFinite(v)) return '¥-';
    if (v === 0) return '¥0';
    let s;
    const abs = Math.abs(v);
    if (abs >= 100) s = v.toFixed(2);
    else if (abs >= 1e-4) s = v.toPrecision(4);
    else s = v.toExponential(2).replace(/\.?0+e/, 'e');
    s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    return '¥' + s;
  }

  const NUM_RE = /([$￥])\s*(\d+(?:\.\d+)?)(?:[eE]([+-]?\d+))?/g;
  function parsePrices(text) {
    const out = [];
    let m;
    NUM_RE.lastIndex = 0;
    while ((m = NUM_RE.exec(text))) {
      out.push({ sym: m[1], val: parseFloat(m[2]) * Math.pow(10, m[3] ? +m[3] : 0) });
    }
    return out;
  }

  /** 把一段含 $/￥ 的文本换算成 "≈¥a/¥b" */
  function cnyForDisplay(text, platform, kind) {
    const ps = parsePrices(text);
    if (!ps.length) return null;
    const parts = ps
      .map(p => cnyValue(p.val, platform, kind))
      .filter(v => v != null)
      .map(fmtCny);
    return parts.length ? '≈' + parts.join('/') : null;
  }

  function makeAnno(text) {
    const s = document.createElement('span');
    s.className = 'cny-anno';
    s.textContent = text;
    return s;
  }

  function billingKind(model) {
    const bm = model && model.pricing && model.pricing.billing_mode;
    if (bm === 'image') return 'image';
    if (bm === 'video') return 'video';
    if (bm === 'per_request') return 'per_request';
    return 'token';
  }

  /** 换算该用哪档倍率：image→图片倍率，video→视频倍率，按次模型按名字判断，其余按 token 倍率 */
  function rateKindForModel(model) {
    const k = billingKind(model);
    if (k === 'image') return 'image';
    if (k === 'video') return 'video';
    if (k === 'per_request') return /video/i.test(model.name) ? 'video' : 'token';
    return 'token';
  }

  /** 优先取顶层价格，顶层缺失时回退阶梯价第一档 */
  function firstPrice(pr, field, tierField) {
    let v = pr[field];
    if (v == null || v === 0) {
      const iv0 = pr.intervals && pr.intervals[0];
      if (iv0) v = iv0[tierField] != null ? iv0[tierField] : iv0[field];
    }
    if (v == null) v = pr[field];
    return v;
  }

  /** 按指定倍率换算（不查分组） */
  function cnyFrom(price, platform, rate) {
    if (price == null || !isFinite(price)) return null;
    if (isCnyPlatform(platform)) return price * rate;   // 已是 CNY
    return price * rate / settings.rate;                // USD → CNY
  }

  /** 分组名缩写，用于汇总行展示 */
  function shortGroupName(name) {
    return String(name || '')
      .replace(/【.*?】/g, '')
      .replace(/官Key.*$/, '')
      .replace(/余额.*$/, '')
      .replace(/多协议兼容.*$/, '')
      .replace(/满血.*$/, '')
      .replace(/文本多模态.*$/, '')
      .replace(/生图-[^-]*$/, '生图')
      .trim();
  }

  /** 某模型在某倍率下的实际费用文案 */
  function lineAmount(model, platform, kind, rate) {
    const pr = model.pricing;
    if (kind === 'token') {
      const inp = cnyFrom(pr.input_price != null ? pr.input_price * 1e6 : null, platform, rate);
      const out = cnyFrom(pr.output_price != null ? pr.output_price * 1e6 : null, platform, rate);
      return '≈' + fmtCny(inp) + ' / ' + fmtCny(out) + ' /1M tokens';
    }
    if (kind === 'image') {
      const p = firstPrice(pr, 'per_request_price', 'per_request_price');
      const v = p != null && p !== 0 ? p : pr.image_output_price;
      return '≈' + fmtCny(cnyFrom(v, platform, rate)) + ' /次';
    }
    if (kind === 'video') {
      let v = firstPrice(pr, 'per_second_price', 'per_second_price');
      let unit = ' /秒';
      if (v == null) { v = firstPrice(pr, 'per_request_price', 'per_request_price'); unit = ' /次'; } // 按次计费的视频模型
      return '≈' + fmtCny(cnyFrom(v, platform, rate)) + unit;
    }
    // per_request
    const v = firstPrice(pr, 'per_request_price', 'per_request_price');
    return '≈' + fmtCny(cnyFrom(v, platform, rate)) + ' /次';
  }

  /** 该平台全部分组的实际费用行（含用户自定义倍率、image/video 独立倍率、停用分组过滤） */
  function summaryLines(model, platform) {
    const kind = rateKindForModel(model);
    const lines = [];
    const pl = data && data.platforms[platform];
    const groups = pl ? pl.groups.filter(g => g.status == null || g.status === 'active') : [];
    for (const g of groups) {
      if (/停用/.test(g.name)) continue;
      const base = data && data.userRates[g.id] != null ? data.userRates[g.id] : g.rate_multiplier;
      const rate = kind === 'image' && g.image_rate_multiplier != null ? g.image_rate_multiplier
        : kind === 'video' && g.video_rate_multiplier != null ? g.video_rate_multiplier
        : base;
      lines.push({
        gid: g.id,
        rate,
        label: '×' + String(rate) + ' ' + shortGroupName(g.name),
        amount: lineAmount(model, platform, kind, rate),
      });
    }
    return lines;
  }

  function findModel(platform, name) {
    if (!data || !data.platforms[platform]) return null;
    return data.platforms[platform].models.find(x => x.name === name) || null;
  }

  /* ============================== 样式 ============================== */
  const CSS = `
.cny-anno{color:#f59e0b;font-weight:600;white-space:nowrap;margin-left:2px}
.cny-chip{color:#f59e0b;font-weight:600;font-size:10px;margin-left:4px;white-space:nowrap;vertical-align:middle}
.cny-summary{color:#6b7280}
.cny-summary .cny-amt{color:#f59e0b;font-weight:600}
.cny-sum-title{font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:.03em;margin-bottom:2px}
.cny-sum-line{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:1px 4px;border-radius:6px;cursor:pointer;transition:background .15s}
.cny-sum-line:hover{background:rgba(249,115,22,.10)}
.cny-sum-line.active{background:rgba(249,115,22,.16);color:#d97706;font-weight:600}
html.dark .cny-sum-line.active{color:#fbbf24}
html.dark .cny-summary{color:#9ca3af}
#vibe-cny-btn{position:fixed;right:18px;bottom:18px;z-index:2147483646;width:38px;height:38px;border-radius:9999px;background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff;font-size:16px;font-weight:700;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 4px 14px rgba(249,115,22,.45);user-select:none;font-family:system-ui,sans-serif}
#vibe-cny-btn:hover{transform:scale(1.06)}
#vibe-cny-panel{position:fixed;right:18px;bottom:64px;z-index:2147483646;width:300px;max-height:70vh;overflow:auto;border-radius:14px;border:1px solid #e5e7eb;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.18);padding:14px;font-size:12.5px;color:#374151;font-family:system-ui,sans-serif}
html.dark #vibe-cny-panel{background:#1c1f26;border-color:#374151;color:#d1d5db}
#vibe-cny-panel h3{margin:0 0 10px;font-size:13px;font-weight:700;display:flex;justify-content:space-between;align-items:center}
#vibe-cny-panel .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0}
#vibe-cny-panel .row label{flex-shrink:0}
#vibe-cny-panel input[type=number],#vibe-cny-panel select{width:110px;border:1px solid #d1d5db;border-radius:7px;padding:3px 6px;font-size:12px;background:#fff;color:#111827}
html.dark #vibe-cny-panel input[type=number],html.dark #vibe-cny-panel select{background:#111827;border-color:#4b5563;color:#e5e7eb}
#vibe-cny-panel .grp-title{margin:9px 0 2px;font-size:11px;font-weight:600;color:#9ca3af;text-transform:uppercase;letter-spacing:.03em}
#vibe-cny-panel .foot{margin-top:10px;padding-top:8px;border-top:1px dashed #e5e7eb;color:#9ca3af;font-size:11px;line-height:1.5}
html.dark #vibe-cny-panel .foot{border-color:#374151}
#vibe-cny-panel .btn{border:1px solid #d1d5db;border-radius:7px;padding:3px 8px;font-size:11.5px;cursor:pointer;background:#f9fafb;color:#374151}
html.dark #vibe-cny-panel .btn{background:#111827;border-color:#4b5563;color:#d1d5db}
#vibe-cny-panel .btn:hover{background:#f3f4f6}
#vibe-cny-panel .status{font-size:11px;color:#9ca3af;margin-top:6px}
#vibe-cny-panel input[type=checkbox]{accent-color:#f97316}
`;

  /* ============================== 标注逻辑 ============================== */

  /** 1) /available-channels：模型 chip 上挂 ≈¥ 小徽标 */
  function annotateChips() {
    if (!data) return;
    // 注意：Tailwind 分数类名（py-0.5 等）不能直接用作 CSS 选择器（`.` 需转义），
    // 所以只用唯一的 cursor-help 类定位模型 chip
    document.querySelectorAll('span.cursor-help').forEach(chip => {
      if (chip.closest('[role="tooltip"]') || chip.querySelector('.cny-chip')) return;
      const platform = chipPlatform(chip);
      if (!platform) return;
      const nameEl = [...chip.childNodes].find(n => n.nodeType === 3); // 模型名文本节点
      const name = nameEl ? nameEl.textContent.trim() : chip.textContent.trim();
      const model = findModel(platform, name);
      if (!model || !model.pricing) return;
      const kind = rateKindForModel(model);
      const pr = model.pricing;
      let val;
      if (kind === 'token') val = pr.input_price != null ? pr.input_price * 1e6 : null;
      else if (kind === 'image' || kind === 'per_request') val = firstPrice(pr, 'per_request_price', 'per_request_price');
      else {
        val = firstPrice(pr, 'per_second_price', 'per_second_price');
        if (val == null) val = firstPrice(pr, 'per_request_price', 'per_request_price');
      }
      if (val == null || val === 0) return;
      const cny = cnyValue(val, platform, kind);
      if (cny == null) return;
      const badge = document.createElement('span');
      badge.className = 'cny-chip';
      badge.textContent = '≈' + fmtCny(cny);
      badge.title = '按所选分组倍率 ×' + effectiveRate(platform, kind) + ' 换算的人民币费用';
      chip.appendChild(badge);
    });
  }

  function chipPlatform(chip) {
    // 桌面表格：chip 所在行的平台列徽章（td > span 文本）
    const tr = chip.closest('tr');
    if (tr) {
      const td = tr.querySelector('td.align-top.px-4.py-3 > span');
      if (td) {
        const t = td.textContent.trim().toLowerCase();
        if (t) return t;
      }
    }
    // 移动端：details summary 里的平台名
    const summary = chip.closest('details');
    if (summary) {
      const s = summary.querySelector('summary span.break-words');
      if (s) return s.textContent.trim().toLowerCase();
    }
    // 兜底：唯一模型名匹配
    if (data) {
      let found = null;
      for (const [pf, pl] of Object.entries(data.platforms)) {
        if (pl.models.some(x => chip.textContent.includes(x.name))) {
          if (found) return null; // 多个平台同名 → 无法确定
          found = pf;
        }
      }
      return found;
    }
    return null;
  }

  /** 2) /available-channels：模型悬停 tooltip 里每行价格追加 ≈¥，并加汇总行 */
  function annotateTooltip(root) {
    if (!data) return;
    const nameEl = root.querySelector('.truncate.font-semibold');
    if (!nameEl) return;
    const platform = tooltipPlatform(root);
    if (!platform) return;
    const model = findModel(platform, nameEl.textContent.trim());
    if (!model || !model.pricing) return;
    const kind = rateKindForModel(model);

    // 每行价格（PricingRow：div.flex.justify-between.gap-2 > span.font-mono）
    root.querySelectorAll('.space-y-2 > div.flex.justify-between.gap-2').forEach(row => {
      const val = row.querySelector('span.font-mono');
      if (!val || val.querySelector('.cny-anno')) return;
      const cny = cnyForDisplay(val.textContent, platform, kind);
      if (cny) val.appendChild(makeAnno(' ' + cny));
    });

    // 区间价格（interval rows，行包在 .space-y-1 里）
    const iv = root.querySelector('.space-y-2 .mt-2.border-t.pt-2');
    if (iv) {
      iv.querySelectorAll('.space-y-1 > div').forEach(row => {
        const last = row.lastElementChild;
        if (!last || last.tagName !== 'SPAN' || last.querySelector('.cny-anno')) return;
        const cny = cnyForDisplay(last.textContent, platform, kind);
        if (cny) last.appendChild(makeAnno(' ' + cny));
      });
    }

    // 汇总行
    const body = root.querySelector('.p-3 > .space-y-2');
    if (body && !body.querySelector('.cny-summary')) {
      const sum = buildSummaryEl(model, platform, 'mt-1 border-t border-dashed border-gray-200 pt-1.5 text-[11px] dark:border-dark-700');
      if (sum) body.appendChild(sum);
    }
  }

  function tooltipPlatform(root) {
    // 头部平台徽章（uppercase）
    const hdr = root.querySelector('.rounded-t-lg .rounded');
    if (hdr) {
      const t = hdr.textContent.trim().toLowerCase();
      if (t && data && data.platforms[t]) return t;
    }
    // 兜底：唯一模型名
    const name = root.querySelector('.truncate.font-semibold');
    if (name && data) {
      let found = null;
      for (const [pf, pl] of Object.entries(data.platforms)) {
        if (pl.models.some(x => x.name === name.textContent.trim())) {
          if (found) return null;
          found = pf;
        }
      }
      return found;
    }
    return null;
  }

  /** 汇总块：列出该平台全部分组的实际费用，点击行切换分组 */
  function buildSummaryEl(model, platform, className) {
    const lines = summaryLines(model, platform);
    if (!lines.length) return null;
    const div = document.createElement('div');
    div.className = 'cny-summary ' + className;
    const title = document.createElement('div');
    title.className = 'cny-sum-title';
    title.textContent = '实际费用 · 点击切换分组';
    div.appendChild(title);
    const hasDataGroups = !!(data && data.platforms[platform] && data.platforms[platform].groups.length);
    const selG = findGroup(platform);
    const selected = settings.groups[platform] != null ? settings.groups[platform] : (selG ? selG.id : null);
    for (const ln of lines) {
      const line = document.createElement('div');
      line.className = 'cny-sum-line' + ((!hasDataGroups || ln.gid === selected) ? ' active' : '');
      line.title = '点击切换为该分组';
      const lab = document.createElement('span');
      lab.textContent = ln.label;
      const amt = document.createElement('span');
      amt.className = 'cny-amt';
      amt.textContent = ln.amount;
      line.appendChild(lab);
      line.appendChild(amt);
      if (ln.gid != null) {
        line.addEventListener('click', () => {
          settings.groups[platform] = ln.gid;
          saveSettings();
          rebuildAll();
        });
      }
      div.appendChild(line);
    }
    return div;
  }

  /** 3) /model-plaza：价格值追加 ≈¥，卡片底部加汇总行 */
  function annotatePlaza() {
    document.querySelectorAll('article.rounded-lg.border.p-4').forEach(card => {
      if (!card.querySelector('.flex.min-h-9')) return; // 不是模型卡
      const nameEl = card.querySelector('span.min-w-0.break-all.text-sm.font-semibold');
      if (!nameEl) return;
      const ctx = plazaContext(card);
      if (!ctx) return;
      const { platform, rate, model } = ctx;
      const kind = ctx.kind;
      // 行标注用按模型类型对应的倍率（image/video 有独立倍率），无模型数据时退回分组倍率
      const mult = (model && model.pricing) ? effectiveRate(platform, kind) : rate;

      // 每个价格值 div：`$5` / `0-200K: $5` / `$3/次`
      card.querySelectorAll('div.break-words.leading-5').forEach(v => {
        if (v.querySelector('.cny-anno')) return;
        const ps = parsePrices(v.textContent);
        if (!ps.length) return;
        const parts = ps.map(p => {
          const cny = isCnyPlatform(platform) ? p.val * mult
            : p.sym === '￥' ? p.val * mult
            : p.val * mult / settings.rate;
          return fmtCny(cny);
        });
        v.appendChild(makeAnno(' ≈' + parts.join('/')));
      });

      // 卡片汇总行（列出全部分组的实际费用，可点击切换）
      if (card.querySelector('.cny-summary')) return;
      let foot = null;
      if (model && model.pricing) {
        foot = buildSummaryEl(model, platform, 'mt-2 border-t border-dashed border-gray-200 pt-1.5 text-[11px] dark:border-dark-700');
      } else if (rate != null) {
        foot = document.createElement('div');
        foot.className = 'cny-summary mt-2 border-t border-dashed border-gray-200 pt-1.5 text-[11px] dark:border-dark-700';
        const s1 = document.createElement('span');
        s1.textContent = '实际费用';
        const s2 = document.createElement('span');
        s2.className = 'cny-amt';
        s2.textContent = '倍率 ×' + String(rate);
        foot.appendChild(s1);
        foot.appendChild(s2);
      }
      if (foot) card.appendChild(foot);
    });
  }

  /** 从卡片所在 section 推导 platform/倍率；优先用接口数据匹配组名 */
  function plazaContext(card) {
    const nameEl = card.querySelector('span.min-w-0.break-all.text-sm.font-semibold');
    const modelName = nameEl.textContent.trim();
    const section = card.closest('section');
    const h2 = section && section.querySelector('h2');
    let groupName = '';
    let hdrRate = null;
    if (h2) {
      const first = h2.firstElementChild;
      if (first) groupName = first.textContent.trim();
      const rateEl = h2.querySelector('span.font-mono');
      if (rateEl) {
        const m = rateEl.textContent.match(/(\d+(?:\.\d+)?)x/);
        if (m) hdrRate = parseFloat(m[1]);
      }
    }
    // 用接口数据匹配组名 → platform + 标准倍率
    if (data) {
      for (const [pf, pl] of Object.entries(data.platforms)) {
        const g = pl.groups.find(x => x.name === groupName);
        if (g) {
          const model = pl.models.find(x => x.name === modelName) || null;
          return {
            platform: pf,
            rate: data.userRates[g.id] != null ? data.userRates[g.id] : g.rate_multiplier,
            model,
            kind: model ? rateKindForModel(model) : 'token',
          };
        }
      }
    }
    // 兜底：无接口数据时用页面上的平台名 + 头部倍率
    const platSpan = section && section.querySelector('header span.rounded-md');
    if (platSpan) {
      const map = { Anthropic: 'anthropic', OpenAI: 'openai', Google: 'gemini', xAI: 'grok', 'Chinese AI': 'chinese_ai', Seedance: 'seedance', Antigravity: 'antigravity' };
      const pf = map[platSpan.textContent.trim()];
      if (pf && hdrRate != null) {
        return { platform: pf, rate: hdrRate, model: null, kind: 'token' };
      }
    }
    return null;
  }

  /** 4) /dashboard /usage /key-usage /keys：纯文本 $X.XX 金额追加 ≈¥（无需倍率） */
  function annotateAmounts() {
    if (!/^\/(dashboard|usage|key-usage|keys)(\/|$)/.test(location.pathname)) return;
    const re = /^\$[\d,]+(\.\d+)?$/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const t = n.textContent.trim();
        if (!re.test(t)) return NodeFilter.FILTER_REJECT;
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('button,a,select,input,textarea,label,svg,script,style,[role="tooltip"],#vibe-cny-panel,#vibe-cny-btn')) return NodeFilter.FILTER_REJECT;
        if (p.querySelector('.cny-anno')) return NodeFilter.FILTER_REJECT;
        if (p.textContent.trim() !== t) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) {
      const p = walker.currentNode.parentElement;
      const val = parseFloat(p.textContent.replace(/[,$]/g, ''));
      if (!isFinite(val)) continue;
      p.appendChild(makeAnno(' ≈' + fmtCny(val / settings.rate)));
    }
  }

  /* ============================== 控制面板 ============================== */
  let panelEl = null, btnEl = null;

  function ensureUI() {
    if (btnEl) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    btnEl = document.createElement('div');
    btnEl.id = 'vibe-cny-btn';
    btnEl.textContent = '¥';
    btnEl.title = '人民币费用换算设置';
    btnEl.addEventListener('click', () => { panelEl.hidden = !panelEl.hidden; });

    panelEl = document.createElement('div');
    panelEl.id = 'vibe-cny-panel';
    panelEl.hidden = true;

    const h3 = document.createElement('h3');
    h3.innerHTML = '人民币费用换算 <span style="cursor:pointer;color:#9ca3af" id="vibe-cny-close">✕</span>';
    h3.querySelector('#vibe-cny-close').addEventListener('click', () => { panelEl.hidden = true; });
    panelEl.appendChild(h3);

    // 启用
    const row0 = document.createElement('div');
    row0.className = 'row';
    row0.innerHTML = '<label>启用标注</label>';
    const en = document.createElement('input');
    en.type = 'checkbox';
    en.checked = !!settings.enabled;
    en.addEventListener('change', () => {
      settings.enabled = en.checked;
      saveSettings();
      if (!settings.enabled) removeAllAnnotations();
    });
    row0.appendChild(en);
    panelEl.appendChild(row0);

    // 汇率
    const row1 = document.createElement('div');
    row1.className = 'row';
    row1.innerHTML = '<label>汇率 1 CNY =</label>';
    const rateIn = document.createElement('input');
    rateIn.type = 'number';
    rateIn.step = '0.01';
    rateIn.min = '0.01';
    rateIn.value = settings.rate;
    rateIn.addEventListener('change', () => {
      const v = parseFloat(rateIn.value);
      if (isFinite(v) && v > 0) { settings.rate = v; saveSettings(); rebuildAll(); }
    });
    row1.appendChild(rateIn);
    row1.appendChild(document.createTextNode('USD'));
    panelEl.appendChild(row1);

    // 分组选择
    const grpBox = document.createElement('div');
    grpBox.id = 'vibe-cny-groups';
    panelEl.appendChild(grpBox);

    const foot = document.createElement('div');
    foot.className = 'foot';
    foot.innerHTML = '海外模型：USD×倍率÷汇率<br>国产模型（已标¥）：×倍率<br>点价格卡片的「实际费用」行可快速切换分组';
    panelEl.appendChild(foot);

    const st = document.createElement('div');
    st.className = 'status';
    st.id = 'vibe-cny-status';
    panelEl.appendChild(st);

    const btnRow = document.createElement('div');
    btnRow.className = 'row';
    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'btn';
    refreshBtn.textContent = '↻ 重新获取分组/价格';
    refreshBtn.addEventListener('click', async () => {
      await loadData(true);
      renderGroups(grpBox);
      rebuildAll();
    });
    btnRow.appendChild(refreshBtn);
    panelEl.appendChild(btnRow);

    document.body.appendChild(btnEl);
    document.body.appendChild(panelEl);

    loadData().then(() => { renderGroups(grpBox); rebuildAll(); });
  }

  function renderGroups(box) {
    box.innerHTML = '';
    if (!data) {
      box.innerHTML = '<div class="status">未获取到分组数据（需登录后刷新）。仅能标注 $ 金额页。</div>';
      return;
    }
    const platforms = Object.keys(data.platforms);
    if (!platforms.length) {
      box.innerHTML = '<div class="status">接口返回空。</div>';
      return;
    }
    for (const pf of platforms) {
      const pl = data.platforms[pf];
      if (!pl.groups.length) continue;
      const t = document.createElement('div');
      t.className = 'grp-title';
      t.textContent = PLATFORM_LABELS[pf] || pf;
      box.appendChild(t);
      const row = document.createElement('div');
      row.className = 'row';
      const sel = document.createElement('select');
      let selected = settings.groups[pf];
      const cur = pl.groups.find(g => g.id === selected);
      if (!cur) selected = pl.groups[0].id;
      pl.groups.forEach(g => {
        const o = document.createElement('option');
        o.value = String(g.id);
        let label = g.name + '（' + (g.rate_multiplier != null ? g.rate_multiplier : 1) + 'x）';
        if (data.userRates[g.id] != null && data.userRates[g.id] !== g.rate_multiplier) {
          label += ' → 你的 ' + data.userRates[g.id] + 'x';
        }
        o.textContent = label;
        o.selected = g.id === selected;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        settings.groups[pf] = parseInt(sel.value, 10);
        saveSettings();
        rebuildAll();
      });
      row.appendChild(sel);
      const hint = document.createElement('span');
      hint.className = 'status';
      const g = pl.groups.find(x => x.id === selected);
      const rate = g ? (data.userRates[g.id] != null ? data.userRates[g.id] : g.rate_multiplier) : 1;
      hint.textContent = '倍率 ' + (rate != null ? rate : 1) + 'x';
      row.appendChild(hint);
      box.appendChild(row);
    }
  }

  /* ============================== 主循环 ============================== */
  function refreshAnnotations() {
    if (!settings.enabled) return;
    annotateChips();
    annotatePlaza();
    annotateAmounts();
    // tooltip 由 MutationObserver 处理
  }

  function removeAllAnnotations() {
    document.querySelectorAll('.cny-anno, .cny-chip, .cny-summary').forEach(el => el.remove());
  }

  /** 分组切换/汇率变更后：清掉旧标注重新生成 */
  function rebuildAll() {
    removeAllAnnotations();
    refreshAnnotations();
    scanTooltips();
  }

  function scanTooltips() {
    if (!data || !settings.enabled) return;
    document.querySelectorAll('[role="tooltip"]').forEach(annotateTooltip);
  }

  let moTimer = null;
  function start() {
    ensureUI();
    refreshAnnotations();
    scanTooltips();
    const mo = new MutationObserver(() => {
      clearTimeout(moTimer);
      moTimer = setTimeout(() => {
        refreshAnnotations();
        scanTooltips();
      }, 250);
    });
    mo.observe(document.body, { childList: true, subtree: true });
    setInterval(() => { refreshAnnotations(); scanTooltips(); }, 4000);
    setInterval(() => { loadData().then(d => { if (d) refreshAnnotations(); }); }, 5 * 60 * 1000);
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
