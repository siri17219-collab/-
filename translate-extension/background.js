// ── 缓存（避免重复请求同一个词）────────────────────────────
const cache = new Map();
const CACHE_MAX = 100;

function cacheSet(key, val) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, val);
}

// ── 消息入口 ─────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'TRANSLATE') {
    handleTranslate(message.text, message.context || '')
      .then(data => sendResponse({ success: true, data }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  
  if (message.type === 'SAVE_VOCAB') {
    handleSaveVocabulary(message.data)
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  
  if (message.type === 'GET_VOCAB') {
    handleGetVocabulary()
      .then(data => sendResponse({ success: true, data }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  
  if (message.type === 'DELETE_VOCAB') {
    handleDeleteVocabulary(message.id)
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  
  if (message.type === 'OPEN_VOCABULARY') {
    chrome.tabs.create({ url: 'vocabulary.html' });
    return true;
  }
});

// ── 带超时的 fetch ────────────────────────────────────────
async function fetchTimeout(url, ms = 7000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

// ── 主入口 ───────────────────────────────────────────────
async function handleTranslate(text, context = '') {
  const key = text.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key);

  const isWord = !/\s/.test(text.trim()) && text.length < 40;
  const isEnglish = /^[a-zA-Z'-]+$/.test(text.trim());

  let result;
  if (isWord && isEnglish) {
    result = await translateEnglishWord(text.trim(), context);
  } else if (isWord) {
    // 非英文单词（法/德/西 等）也走词典路径
    result = await translateNonEnglishWord(text.trim(), context);
  } else {
    result = await translateGeneral(text.trim(), false);
  }

  cacheSet(key, result);
  return result;
}

// ── 英文单词：Free Dictionary API + Google（并行）─────────
async function translateEnglishWord(word, context = '') {
  const [dictSettled, googleSettled] = await Promise.allSettled([
    fetchFreeDictionary(word),
    fetchGoogleDict(word),
  ]);

  const dictEntry = dictSettled.status === 'fulfilled' ? dictSettled.value : null;
  const googleData = googleSettled.status === 'fulfilled' ? googleSettled.value : null;

  if (!dictEntry && !googleData) throw new Error('两个 API 均请求失败');
  if (!dictEntry) return googleData;  // 仅有 Google 数据时降级返回

  const phonetic = extractPhonetic(dictEntry);
  const googleDefs = (googleData?.definitions) || [];
  const dictMeanings = (dictEntry.meanings || []).slice(0, 4);

  // ── 第一步：组装结构，标记哪些需要翻译 ───────────────────
  const meanings = dictMeanings.map(m => {
    const pos = m.partOfSpeech || '';
    // 尝试从 Google 匹配同词性的中文释义（不区分大小写）
    const gDef = googleDefs.find(g =>
      g.pos && pos && g.pos.toLowerCase() === pos.toLowerCase()
    );
    return {
      pos,
      zhMeanings: gDef?.meanings || [],          // 来自 Google dt=bd
      englishDef: m.definitions?.[0]?.definition || '',
      example: m.definitions?.[0]?.example || '',
      exampleZh: '',
    };
  });

  // ── 第二步：收集需要翻译的文本，合并成一次批量请求 ─────────
  // 规则：zhMeanings 为空 → 翻译 englishDef 作为兜底；有 example → 翻译 example
  const textsToTranslate = [];
  const textMap = [];  // {meaningIdx, field: 'def' | 'example'}

  meanings.forEach((m, i) => {
    if (m.zhMeanings.length === 0) {
      // dt=bd 无数据时，直接翻译单词本身而非冗长的英文定义
      // 这样 "framework" → "框架"，而不是 "一种支撑结构，包括..."
      textsToTranslate.push(word);
      textMap.push({ i, field: 'def' });
    }
    if (m.example) {
      textsToTranslate.push(m.example);
      textMap.push({ i, field: 'example' });
    }
  });

  // 语境句子翻译（若 context 包含该词且不是整个 context 就是该词）
  const contextSentence = context && context.trim() !== word ? context.trim() : '';
  if (contextSentence) {
    textsToTranslate.push(contextSentence);
    textMap.push({ i: -1, field: 'context' });
  }

  let contextZh = '';
  if (textsToTranslate.length > 0) {
    const translated = await batchTranslate(textsToTranslate, 'auto', 'zh-CN');
    textMap.forEach(({ i, field }, j) => {
      const t = translated[j] || '';
      if (field === 'def') {
        if (t) meanings[i].zhMeanings = [t];
      } else if (field === 'example') {
        meanings[i].exampleZh = t;
      } else if (field === 'context') {
        contextZh = t;
      }
    });
  }

  // ── 第三步：识别当前语境释义 ─────────────────────────────
  // 将所有释义按频率展平，找出出现在语境译文中的那个
  const allMeanings = meanings.flatMap(m => m.zhMeanings).filter(Boolean);
  const contextMeaning = findContextMeaning(allMeanings, contextZh);

  return { type: 'word-rich', word, phonetic, meanings, contextSentence, contextZh, contextMeaning };
}

// ── 从语境译文中识别最贴切的释义 ─────────────────────────────
// 原理：Google 已将语境句子翻译为中文，哪个释义词出现在译文中就是语境义
function findContextMeaning(allMeanings, contextZh) {
  if (!contextZh || !allMeanings.length) return allMeanings[0] || '';

  // 优先找长度 ≥ 2 的精确子串匹配（避免单字误判）
  for (const m of allMeanings) {
    if (m && m.length >= 2 && contextZh.includes(m)) return m;
  }
  // 再试单字匹配
  for (const m of allMeanings) {
    if (m && contextZh.includes(m)) return m;
  }
  // 无匹配则返回频率最高的（第一个）
  return allMeanings[0] || '';
}

// ── 非英文单词（法/德/西/日等）──────────────────────────────
async function translateNonEnglishWord(word, context = '') {
  const googleData = await translateGoogle(word, true, 'gtx');
  if (!googleData || googleData.type === 'already-cn') return googleData;

  // 语境句子翻译
  let contextSentence = context && context.trim() !== word ? context.trim() : '';
  let contextZh = '';
  if (contextSentence) {
    const [ctxTrans] = await batchTranslate([contextSentence], 'auto', 'zh-CN');
    contextZh = ctxTrans || '';
  }

  // 将 Google dt=bd 的结果包装成 word-rich 格式
  if (googleData.definitions && googleData.definitions.length > 0) {
    const meanings = googleData.definitions.map(def => ({
      pos: def.pos,
      zhMeanings: def.meanings,
      example: '',
      exampleZh: '',
    }));
    const allMeanings = meanings.flatMap(m => m.zhMeanings).filter(Boolean);
    const contextMeaning = findContextMeaning(allMeanings, contextZh);
    return { type: 'word-rich', word, phonetic: '', meanings, contextSentence, contextZh, contextMeaning };
  }

  return { ...googleData, contextSentence, contextZh, contextMeaning: '' };
}

// ── Free Dictionary API ──────────────────────────────────
async function fetchFreeDictionary(word) {
  const res = await fetchTimeout(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
    6000
  );
  if (!res.ok) throw new Error(`FreeDictionary ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) throw new Error('FreeDictionary 无结果');
  return data[0];
}

function extractPhonetic(entry) {
  if (entry.phonetic) return entry.phonetic;
  const p = (entry.phonetics || []).find(p => p.text);
  return p?.text || '';
}

// ── Google 词典（dt=bd 获取中文释义）─────────────────────
async function fetchGoogleDict(word) {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx'); // gtx 是唯一可靠支持 dt=bd 词典数据的客户端
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', 'zh-CN');
  url.searchParams.set('q', word);
  url.searchParams.append('dt', 't');
  url.searchParams.append('dt', 'bd');

  const res = await fetchTimeout(url.toString(), 7000);
  if (!res.ok) throw new Error(`Google ${res.status}`);
  const data = await res.json();

  const translation = (data[0] || []).map(s => s?.[0] || '').join('').trim();
  const sourceLang = data[2] || 'und';

  if (['zh-CN', 'zh-TW', 'zh'].includes(sourceLang)) {
    return { type: 'already-cn', translation: '（已是中文）', sourceLang };
  }

  const definitions = Array.isArray(data[1])
    ? data[1].map(e => ({ pos: e[0] || '', meanings: (e[1] || []).slice(0, 5) })).filter(d => d.pos)
    : [];

  return { type: 'word', translation, definitions, sourceLang };
}

// ── 批量翻译（用分隔符合并成一次请求）───────────────────────
async function batchTranslate(texts, sl = 'auto', tl = 'zh-CN') {
  const SEP = '\n||||\n';
  const filled = texts.map(t => t || ' ');
  const combined = filled.join(SEP);

  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'dict-chrome-ex');
  url.searchParams.set('sl', sl);
  url.searchParams.set('tl', tl);
  url.searchParams.set('q', combined);
  url.searchParams.append('dt', 't');

  try {
    const res = await fetchTimeout(url.toString(), 7000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const full = (data[0] || []).map(s => s?.[0] || '').join('');
    const parts = full.split(/\|\|\|\|/).map(s => s.trim());
    // 补齐数量
    while (parts.length < texts.length) parts.push('');
    return parts;
  } catch (e) {
    return texts.map(() => '');
  }
}

// ── 验证翻译结果是否有效 ──────────────────────────────────
function looksTranslated(original, translated) {
  if (!translated || !translated.trim()) return false;
  if (translated.trim() === original.trim()) return false;

  const srcIsChinese = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(original);
  const hasChinese = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(translated);

  if (!srcIsChinese && !hasChinese) return false;

  // 中英夹杂检测：原文不是中文时，译文里的拉丁字母比例不应超过 40%
  if (!srcIsChinese && hasChinese) {
    const latinWords = (translated.match(/\b[a-zA-Z]{2,}\b/g) || []);
    const chineseChars = (translated.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []);
    // 英文词数超过中文字符数的一半，视为混杂
    if (latinWords.length > chineseChars.length * 0.5) return false;
  }

  return true;
}

// ── 非英文 / 短语 / 句子 ──────────────────────────────────
async function translateGeneral(text, isWord) {
  // 句子和单词都只用 Google（MyMemory 对非英文来源容易中英夹杂）
  // 失败时用更宽松的参数重试一次
  try {
    const result = await translateGoogle(text, isWord, 'dict-chrome-ex');
    if (!isWord && !looksTranslated(text, result.translation)) {
      throw new Error('翻译结果无效');
    }
    return result;
  } catch (e) {
    // 换用 gtx 客户端重试
    const result = await translateGoogle(text, isWord, 'gtx');
    if (!isWord && !looksTranslated(text, result.translation)) {
      throw new Error('翻译结果中英夹杂，请重试');
    }
    return result;
  }
}

// ── Google 翻译（client 可配置）──────────────────────────
// dict-chrome-ex：Chrome 词典使用，质量更高、更自然
// gtx：备用，兼容性更好
async function translateGoogle(text, isWord, client = 'dict-chrome-ex') {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', client);
  url.searchParams.set('sl', 'auto');
  url.searchParams.set('tl', 'zh-CN');
  url.searchParams.set('q', text);
  url.searchParams.append('dt', 't');
  if (isWord) url.searchParams.append('dt', 'bd');

  const res = await fetchTimeout(url.toString(), 7000);
  if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
  const data = await res.json();

  const translation = (data[0] || []).map(s => s?.[0] || '').join('').trim();
  if (!translation) throw new Error('Google 返回空结果');
  if (translation === text.trim()) throw new Error('Google 返回原文');

  const sourceLang = data[2] || 'und';
  if (['zh-CN', 'zh-TW', 'zh'].includes(sourceLang)) {
    return { type: 'already-cn', translation: '（已是中文）', sourceLang };
  }

  let definitions = [];
  if (isWord && Array.isArray(data[1])) {
    definitions = data[1]
      .map(e => ({ pos: e[0] || '', meanings: (e[1] || []).slice(0, 5) }))
      .filter(d => d.pos && d.meanings.length > 0);
  }

  return {
    type: definitions.length > 0 ? 'word' : 'sentence',
    translation,
    definitions,
    sourceLang,
  };
}

// ── 生词本相关函数 ──────────────────────────────────────────
async function handleSaveVocabulary(data) {
  const vocabItem = {
    id: Date.now().toString(),
    word: data.word || '',
    phonetic: data.phonetic || '',
    contextMeaning: data.contextMeaning || '',
    contextZh: data.contextZh || '',
    contextSentence: data.contextSentence || '',
    meanings: data.meanings || [],
    translation: data.translation || '',
    definitions: data.definitions || [],
    type: data.type || 'word',
    createdAt: new Date().toISOString(),
  };

  const result = await chrome.storage.local.get('vocabulary');
  const vocabulary = result.vocabulary || [];
  
  // 检查是否已存在
  const exists = vocabulary.some(v => v.word === vocabItem.word);
  if (exists) {
    throw new Error('该单词已收藏');
  }
  
  vocabulary.unshift(vocabItem); // 添加到列表开头
  await chrome.storage.local.set({ vocabulary });
}

async function handleGetVocabulary() {
  const result = await chrome.storage.local.get('vocabulary');
  return result.vocabulary || [];
}

async function handleDeleteVocabulary(id) {
  const result = await chrome.storage.local.get('vocabulary');
  const vocabulary = result.vocabulary || [];
  const filtered = vocabulary.filter(v => v.id !== id);
  await chrome.storage.local.set({ vocabulary: filtered });
}
