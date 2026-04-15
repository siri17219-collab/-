(function () {
  'use strict';

  // 防止重复注入
  if (window.__trExtLoaded__) return;
  window.__trExtLoaded__ = true;

  // ── 状态 ─────────────────────────────────────────────────
  let dot = null;
  let bubble = null;
  let savedText = '';
  let savedContext = '';
  let hideTimer = null;
  let reqGen = 0;

  // 记录绿点的视口坐标（用于气泡定位）
  let dotViewX = 0;
  let dotViewY = 0;

  // ── 工具函数 ──────────────────────────────────────────────
  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  const POS_MAP = {
    noun: '名词', verb: '动词', adjective: '形容词', adverb: '副词',
    pronoun: '代词', preposition: '介词', conjunction: '连词',
    interjection: '感叹词', article: '冠词', numeral: '数词',
    exclamation: '感叹词', abbreviation: '缩写', particle: '助词',
    prefix: '前缀', suffix: '后缀', phrase: '短语',
  };

  function translatePos(pos) {
    return POS_MAP[(pos || '').toLowerCase()] || pos;
  }

  // ── 获取选区末端（视口坐标）─────────────────────────────────
  function getSelectionEndViewport(selection) {
    try {
      const rects = selection.getRangeAt(0).getClientRects();
      if (rects.length === 0) {
        const r = selection.getRangeAt(0).getBoundingClientRect();
        return { x: r.right, y: r.top };
      }
      const last = rects[rects.length - 1];
      return { x: last.right, y: last.top };
    } catch (e) {
      return null;
    }
  }

  // ── 获取选词所在的句子（作为上下文）────────────────────────
  function getContext(selection) {
    try {
      const fullText = selection.getRangeAt(0).startContainer.textContent || '';
      const word = selection.toString().trim();
      const idx = fullText.indexOf(word);
      if (idx === -1) return fullText.slice(0, 200);

      // 向前找句子起点（遇到 .!?\n 为止）
      let start = idx;
      for (let i = idx - 1; i >= 0; i--) {
        if (/[.!?\n]/.test(fullText[i])) { start = i + 1; break; }
        if (idx - i > 200) { start = i; break; }
      }
      // 向后找句子终点
      let end = idx + word.length;
      for (let i = end; i < fullText.length; i++) {
        if (/[.!?\n]/.test(fullText[i])) { end = i + 1; break; }
        if (i - idx > 300) { end = i; break; }
      }

      return fullText.slice(start, end).trim();
    } catch (e) {
      return '';
    }
  }

  // ── 创建绿点（position: fixed，视口坐标）────────────────────
  function showDot(vx, vy) {
    removeDot();
    dotViewX = vx;
    dotViewY = vy;

    dot = document.createElement('div');
    // 用 Object.assign 逐属性设置，不使用 all:initial
    Object.assign(dot.style, {
      position:     'fixed',
      left:         (vx + 4) + 'px',
      top:          (vy - 10) + 'px',
      width:        '12px',
      height:       '12px',
      background:   '#22c55e',
      borderRadius: '50%',
      cursor:       'pointer',
      zIndex:       '2147483646',
      boxShadow:    '0 1px 6px rgba(34,197,94,0.65)',
      transition:   'transform 0.15s ease, box-shadow 0.15s ease',
      pointerEvents:'auto',
      margin:       '0',
      padding:      '0',
      border:       'none',
      outline:      'none',
      display:      'block',
      opacity:      '1',
      visibility:   'visible',
    });

    dot.addEventListener('mouseenter', () => {
      dot.style.transform = 'scale(1.35)';
      dot.style.boxShadow = '0 2px 10px rgba(34,197,94,0.75)';
      clearTimeout(hideTimer);
      onDotEnter();
    });
    dot.addEventListener('mouseleave', () => {
      dot.style.transform = '';
      dot.style.boxShadow = '0 1px 6px rgba(34,197,94,0.65)';
      startHideTimer();
    });

    document.body.appendChild(dot);
  }

  function removeDot() {
    if (dot) { dot.remove(); dot = null; }
  }

  // ── 创建气泡（position: fixed）──────────────────────────────
  function createBubble() {
    removeBubble();

    bubble = document.createElement('div');
    Object.assign(bubble.style, {
      position:   'fixed',
      background: '#ffffff',
      borderRadius: '12px',
      boxShadow:  '0 4px 24px rgba(0,0,0,0.14), 0 1px 4px rgba(0,0,0,0.08)',
      border:     '1px solid rgba(0,0,0,0.09)',
      padding:    '12px 14px',
      minWidth:   '120px',
      maxWidth:   '320px',
      zIndex:     '2147483645',
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
      fontSize:   '13px',
      lineHeight: '1.6',
      color:      '#1f2937',
      pointerEvents: 'auto',
      display:    'block',
      opacity:    '1',
      visibility: 'visible',
      margin:     '0',
    });

    bubble.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    bubble.addEventListener('mouseleave', () => startHideTimer());

    document.body.appendChild(bubble);
  }

  function removeBubble() {
    if (bubble) { bubble.remove(); bubble = null; }
  }

  // ── 气泡定位（保持在视口内）──────────────────────────────────
  function positionBubble() {
    if (!bubble) return;

    let x = dotViewX + 16;
    let y = dotViewY - 4;

    bubble.style.left = x + 'px';
    bubble.style.top  = y + 'px';

    // 读取实际尺寸后再调整
    requestAnimationFrame(() => {
      if (!bubble) return;
      const br = bubble.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (br.right > vw - 10) {
        x = dotViewX - br.width - 6;
        bubble.style.left = x + 'px';
      }
      if (br.bottom > vh - 10) {
        y = dotViewY - br.height + 12;
        bubble.style.top = y + 'px';
      }
      if (y < 4) {
        bubble.style.top = '4px';
      }
    });
  }

  // ── 渲染 loading ──────────────────────────────────────────
  function showLoading() {
    if (!bubble) return;
    bubble.innerHTML = `
      <div style="display:flex;align-items:center;gap:7px;color:#9ca3af;font-size:12px;">
        <svg style="animation:__tr_spin__ 0.8s linear infinite;flex-shrink:0;"
             width="13" height="13" viewBox="0 0 24 24" fill="none"
             stroke="#22c55e" stroke-width="2.5" stroke-linecap="round">
          <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83
                   M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
        </svg>
        翻译中…
      </div>`;
  }

  // ── 词性缩写 ─────────────────────────────────────────────
  const POS_ABBR = {
    noun: 'n.', verb: 'v.', adjective: 'adj.', adverb: 'adv.',
    pronoun: 'pron.', preposition: 'prep.', conjunction: 'conj.',
    interjection: 'int.', article: 'art.', exclamation: 'excl.',
    abbreviation: 'abbr.', particle: 'part.', phrase: 'phr.',
    prefix: 'pref.', suffix: 'suf.',
  };

  function posAbbr(pos) {
    return POS_ABBR[(pos || '').toLowerCase()] || pos || '';
  }

  // ── 渲染翻译结果 ──────────────────────────────────────────
  function renderResult(data) {
    if (!bubble) return;
    let html = '';

    if (data.type === 'already-cn') {
      // ── 已是中文 ──
      html = `<div style="color:#9ca3af;font-size:12px;">（已是中文）</div>`;

    } else if (data.type === 'word-rich') {
      // ── 词头：单词 + 音标 ──
      html += `
        <div style="margin-bottom:10px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
          <span style="font-size:16px;font-weight:700;color:#111827;">${escHtml(data.word)}</span>
          ${data.phonetic ? `<span style="font-size:12px;color:#9ca3af;">${escHtml(data.phonetic)}</span>` : ''}
        </div>`;

      // ── 语境释义（最高优先级）──
      if (data.contextMeaning || data.contextZh) {
        html += `
          <div style="background:#f0fdf4;border-left:3px solid #22c55e;
                      border-radius:0 8px 8px 0;padding:8px 10px;margin-bottom:12px;">
            <div style="font-size:10px;color:#6b7280;margin-bottom:4px;letter-spacing:.04em;">当前语境</div>`;
        if (data.contextMeaning) {
          html += `<div style="font-size:17px;font-weight:700;color:#15803d;margin-bottom:3px;">
                     ${escHtml(data.contextMeaning)}
                   </div>`;
        }
        if (data.contextZh) {
          html += `<div style="font-size:11px;color:#6b7280;line-height:1.6;">${escHtml(data.contextZh)}</div>`;
        }
        html += `</div>`;
      }

      // ── 全部释义（按频率：Google dt=bd 返回顺序即频率顺序）──
      if (data.meanings && data.meanings.length > 0) {
        html += `<div style="font-size:10px;color:#9ca3af;margin-bottom:6px;letter-spacing:.04em;">全部释义</div>`;

        data.meanings.forEach((m, i) => {
          if (i > 0) {
            html += `<div style="height:1px;background:#f3f4f6;margin:8px -14px;"></div>`;
          }

          const abbr = posAbbr(m.pos);
          // 将语境释义提前，其余按原频率顺序
          let orderedMeanings = [...(m.zhMeanings || [])];
          if (data.contextMeaning && orderedMeanings.includes(data.contextMeaning)) {
            orderedMeanings = [
              data.contextMeaning,
              ...orderedMeanings.filter(x => x !== data.contextMeaning),
            ];
          }

          html += `
            <div>
              <div style="display:flex;align-items:baseline;gap:6px;margin-bottom:${m.example ? 5 : 0}px;">
                <span style="font-size:11px;color:#6b7280;font-style:italic;flex-shrink:0;min-width:24px;">
                  ${escHtml(abbr)}
                </span>
                <span style="font-size:13px;color:#111827;line-height:1.6;">
                  ${orderedMeanings.map((zh, idx) => {
                    const isCtx = zh === data.contextMeaning;
                    return isCtx
                      ? `<span style="font-weight:700;color:#15803d;">${escHtml(zh)}</span>`
                      : `<span style="color:${idx === 0 ? '#374151' : '#6b7280'};">${escHtml(zh)}</span>`;
                  }).join('<span style="color:#d1d5db;margin:0 2px;">·</span>')}
                </span>
              </div>`;

          if (m.example) {
            html += `
              <div style="font-size:11px;color:#6b7280;line-height:1.6;padding-left:28px;font-style:italic;">
                "${escHtml(m.example)}"
              </div>`;
            if (m.exampleZh) {
              html += `
                <div style="font-size:11px;color:#9ca3af;line-height:1.5;padding-left:28px;">
                  ${escHtml(m.exampleZh)}
                </div>`;
            }
          }

          html += `</div>`;
        });
      }

    } else if (data.type === 'word' && data.definitions && data.definitions.length > 0) {
      // ── 普通单词（Google dt=bd，无音标）──
      html += `
        <div style="font-size:16px;font-weight:700;color:#111827;margin-bottom:10px;">
          ${escHtml(data.translation)}
        </div>`;

      data.definitions.forEach((def, i) => {
        if (i > 0) {
          html += `<div style="height:1px;background:#f3f4f6;margin:8px -14px;"></div>`;
        }
        html += `
          <div style="display:flex;align-items:baseline;gap:6px;">
            <span style="font-size:12px;color:#6b7280;font-style:italic;flex-shrink:0;min-width:22px;">
              ${escHtml(posAbbr(def.pos))}
            </span>
            <span style="font-size:14px;color:#111827;">${def.meanings.map(escHtml).join('；')}</span>
          </div>`;
      });

    } else {
      // ── 句子/短语 ──
      html = `<div style="color:#1f2937;line-height:1.65;">${escHtml(data.translation)}</div>`;
    }

    // 检查是否已收藏
    checkFavoriteStatus(data.word || data.translation).then(isFavorited => {
      const starFill = isFavorited ? 'fill="#f59e0b"' : '';
      const starContent = isFavorited
        ? '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="#f59e0b"/>'
        : '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
      
      // ── 收藏按钮和入口按钮 ─────────────────────────────────────
      html += `
        <div style="position:absolute;top:8px;right:8px;display:flex;flex-direction:column;align-items:center;gap:4px;">
          <button id="__tr_favorite_btn" data-word="${escHtml(data.word || data.translation)}" title="${isFavorited ? '取消收藏' : '收藏到生词本'}" style="
            background:none;border:none;cursor:pointer;padding:4px;
            border-radius:6px;transition:background 0.2s;
          " onmouseover="this.style.background='#f3f4f6'" onmouseout="this.style.background='none'">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2">
              ${starContent}
            </svg>
          </button>
          <button id="__tr_vocab_btn" title="生词本" style="
            background:none;border:none;cursor:pointer;padding:3px;
            border-radius:4px;transition:background 0.2s;font-size:10px;
            color:#9ca3af;
          " onmouseover="this.style.background='#f3f4f6'" onmouseout="this.style.background='none'">
            📚
          </button>
        </div>`;

      bubble.innerHTML = html;
      positionBubble();

      // ── 绑定按钮事件 ───────────────────────────────────────────
      const favoriteBtn = document.getElementById('__tr_favorite_btn');
      const vocabBtn = document.getElementById('__tr_vocab_btn');

      if (favoriteBtn) {
        favoriteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const word = favoriteBtn.dataset.word;
          if (isFavorited) {
            unfavoriteWord(word);
          } else {
            saveToVocabulary(data);
          }
        });
      }

      if (vocabBtn) {
        vocabBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openVocabulary();
        });
      }
    });
  }

  // ── 检查收藏状态 ───────────────────────────────────────────
  async function checkFavoriteStatus(word) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_VOCAB' });
      if (res && res.success) {
        const vocab = res.data || [];
        return vocab.some(v => v.word && v.word.toLowerCase() === word.toLowerCase());
      }
    } catch {}
    return false;
  }

  // ── 取消收藏 ───────────────────────────────────────────────
  async function unfavoriteWord(word) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_VOCAB' });
      if (res && res.success) {
        const vocab = res.data || [];
        const item = vocab.find(v => v.word && v.word.toLowerCase() === word.toLowerCase());
        if (item) {
          await chrome.runtime.sendMessage({ type: 'DELETE_VOCAB', id: item.id });
          showToast('已取消收藏');
          // 更新星标状态
          renderFavoriteButton(false);
        }
      }
    } catch {
      showToast('操作失败');
    }
  }

  function renderFavoriteButton(isFavorited) {
    const btn = document.getElementById('__tr_favorite_btn');
    if (!btn) return;
    const word = btn.dataset.word || '';
    const starContent = isFavorited
      ? '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="#f59e0b"/>'
      : '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
    btn.title = isFavorited ? '取消收藏' : '收藏到生词本';
    btn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2">
        ${starContent}
      </svg>
    `;
  }

  // ── 收藏到生词本 ───────────────────────────────────────────
  function saveToVocabulary(data) {
    try {
      chrome.runtime.sendMessage(
        { type: 'SAVE_VOCAB', data },
        (res) => {
          try {
            if (chrome.runtime.lastError) {
              showToast('收藏失败');
            } else if (res && res.success) {
              showToast('已收藏到生词本');
            } else {
              showToast(res?.error || '收藏失败');
            }
          } catch {
            showToast('收藏失败');
          }
        }
      );
    } catch {
      showToast('收藏失败');
    }
  }

  // ── 打开生词本 ─────────────────────────────────────────────
  function openVocabulary() {
    try {
      chrome.runtime.sendMessage({ type: 'OPEN_VOCABULARY' });
    } catch {
      showToast('无法打开生词本');
    }
  }

  // ── 显示 Toast 提示 ─────────────────────────────────────────
  function showToast(msg) {
    const toast = document.createElement('div');
    Object.assign(toast.style, {
      position: 'fixed',
      bottom: '20px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: '#1f2937',
      color: '#fff',
      padding: '8px 16px',
      borderRadius: '8px',
      fontSize: '13px',
      zIndex: '2147483647',
      opacity: '0',
      transition: 'opacity 0.3s',
      fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    });
    toast.textContent = msg;
    document.body.appendChild(toast);
    requestAnimationFrame(() => { toast.style.opacity = '1'; });
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 2000);
  }

  function renderError(msg) {
    if (!bubble) return;
    bubble.innerHTML = `<div style="color:#ef4444;font-size:12px;">${escHtml(msg || '翻译失败，请重试')}</div>`;
  }

  // ── 悬停绿点：发起翻译请求 ────────────────────────────────
  function onDotEnter() {
    if (bubble) return; // 已在显示
    createBubble();
    showLoading();
    positionBubble();

    const gen = ++reqGen;
    const timeoutId = setTimeout(() => {
      if (gen === reqGen) renderError('请求超时，请检查网络');
    }, 12000);

    // chrome.runtime 在扩展上下文失效时是会抛异常的 getter，
    // 必须把所有访问（包括检查）都放在 try-catch 内
    try {
      chrome.runtime.sendMessage(
        { type: 'TRANSLATE', text: savedText, context: savedContext },
        (res) => {
          clearTimeout(timeoutId);
          if (gen !== reqGen) return;
          try {
            if (chrome.runtime.lastError) {
              renderError('扩展通信失败，请刷新页面');
            } else if (!res || !res.success) {
              renderError(res?.error || '翻译失败');
            } else {
              renderResult(res.data);
            }
          } catch {
            renderError('扩展上下文失效，请刷新页面');
          }
        }
      );
    } catch {
      clearTimeout(timeoutId);
      renderError('扩展上下文失效，请刷新页面');
    }
  }

  // ── 自动隐藏计时器 ────────────────────────────────────────
  function startHideTimer() {
    hideTimer = setTimeout(() => {
      removeBubble();
      removeDot();
      savedText = '';
    }, 350);
  }

  function hideAll() {
    clearTimeout(hideTimer);
    removeBubble();
    removeDot();
    savedText = '';
  }

  // ── 监听鼠标松开：检测选中文本 ───────────────────────────────
  document.addEventListener('mouseup', (e) => {
    if (dot && dot.contains(e.target)) return;
    if (bubble && bubble.contains(e.target)) return;

    // 稍作延迟，等浏览器完成选区
    setTimeout(() => {
      const sel = window.getSelection();
      const text = (sel && sel.toString()) ? sel.toString().trim() : '';

      if (text.length > 0 && text.length < 500) {
        removeBubble(); // 新选区，重置气泡
        savedText = text;
        savedContext = getContext(sel);

        const pos = getSelectionEndViewport(sel);
        if (pos) {
          showDot(pos.x, pos.y);
        }
      }
    }, 30);
  });

  // ── 点击其他位置：收起所有 ────────────────────────────────
  document.addEventListener('mousedown', (e) => {
    if (dot && dot.contains(e.target)) return;
    if (bubble && bubble.contains(e.target)) return;
    // 有选中文本时（准备新选区），不立即 hideAll，等 mouseup 再判断
  });

  // ── 点击空白处（无选中）：收起 ────────────────────────────
  document.addEventListener('click', (e) => {
    if (dot && dot.contains(e.target)) return;
    if (bubble && bubble.contains(e.target)) return;

    const sel = window.getSelection();
    if (!sel || sel.toString().trim() === '') {
      hideAll();
    }
  });

  // ── 滚动时隐藏（fixed 元素会飘移）────────────────────────
  window.addEventListener('scroll', () => {
    hideAll();
  }, { passive: true });

})();
